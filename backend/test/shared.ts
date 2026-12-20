import assert from "node:assert/strict"
import { test } from "node:test"
import type { NewsCache } from "../redis.ts"
import { MAX_AGE_MS } from "../candidates.ts"
import { devicePicks, markDisplayed, withSourceLock } from "../shared.ts"

function memoryCache(): NewsCache {
  const batches = new Map<string, string>()
  const seen = new Map<string, Map<number, number>>()
  const locks = new Map<string, string>()
  return {
    async getPicks(id) { return batches.get(id) ?? null },
    async savePicks(id, value) { batches.set(id, value) },
    async clearPicks(id) { batches.delete(id) },
    async displayed(id, now) {
      return [...(seen.get(id) ?? [])].filter(([, expires]) => expires > now).map(([id]) => id)
    },
    async markDisplayed(id, entries) {
      const history = seen.get(id) ?? new Map()
      for (const item of entries) history.set(item.id, item.expiresAt)
      seen.set(id, history)
    },
    async acquire(id, owner) {
      if (locks.has(id)) return false
      locks.set(id, owner)
      return true
    },
    async owns(id, owner) { return locks.get(id) === owner },
    async release(id, owner) { if (locks.get(id) === owner) locks.delete(id) },
  }
}

const rows = Array.from({ length: 45 }, (_, id) => ({
  id: id + 1, articleKey: "https://example.org/" + id, url: "https://example.org/" + id,
  headline: "New story " + id, description: null, date: new Date(),
  sources: [{ providerId: "DEV", sourceItemId: String(id), score: id }],
}))

test("rank once per device, reuse remaining picks, and skip displayed and waiting stories", async () => {
  const cache = memoryCache()
  let reads = 0
  const request = (device: string, waiting: number[] = [], sites = ["HN", "DEV"]) =>
    devicePicks(cache, device, sites, waiting, async excluded => {
      reads++
      return rows.filter(row => !excluded.includes(row.id))
    })
  const first = await request("alice")
  assert.equal(first.ranked.length, 20)
  assert.equal(first.ranked[0].id, 45)
  assert.deepEqual(await cache.displayed("alice", Date.now()), [])
  assert.deepEqual((await request("alice", [], ["DEV", "HN"])).ranked, first.ranked)
  assert.equal(reads, 1)
  await markDisplayed(cache, "alice", first.ranked.slice(0, 18))
  const left = await request("alice")
  assert.deepEqual(left.ranked, first.ranked.slice(18))
  assert.equal(reads, 1)
  const next = await request("alice", left.ranked.map(r => r.id))
  assert.equal(next.ranked.length, 20)
  assert.ok(next.ranked.every(row => row.id <= 25))
  assert.deepEqual((await request("bob")).ranked.map(r => r.id), first.ranked.map(r => r.id))
  assert.equal(reads, 3)
  await request("alice", [], ["DEV"])
  assert.equal(reads, 4)
  assert.deepEqual((await request("alice", [], [])).ranked, [])
  assert.equal(await cache.getPicks("alice"), null)
  assert.equal(reads, 4)
  assert.ok(await cache.getPicks("bob"))
  assert.deepEqual(await cache.displayed("alice", Date.now() + MAX_AGE_MS + 1), [])
})

test("five computers share the provider lock, and a failed refresh releases it", async () => {
  const cache = memoryCache()
  let refreshes = 0
  const run = () => withSourceLock(cache, "DEV", async owns => {
    refreshes++
    assert.equal(await owns(), true)
    return { nextCheck: Date.now() + 60000 }
  })
  await Promise.all(Array.from({ length: 5 }, run))
  assert.equal(refreshes, 1)
  await assert.rejects(withSourceLock(cache, "DEV", async () => { throw new Error("DB failure") }))
  await run()
  assert.equal(refreshes, 2)
})

test("unreachable Redis uses saved stories without starting a provider download", async () => {
  const cache = memoryCache()
  await markDisplayed(cache, "alice", [rows[2]])
  cache.getPicks = async () => { throw new Error("offline") }
  const result = await devicePicks(cache, "alice", ["DEV"], [1], async (excluded, refresh) => {
    assert.equal(refresh, false)
    assert.deepEqual(excluded, [1, 3])
    return [rows[1]]
  })
  assert.equal(result.via, "postgres")
  assert.equal(result.ranked[0].id, 2)
})
