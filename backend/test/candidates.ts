import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { loadCandidates } from "../candidates.ts"
import { connectDatabase } from "../storage.ts"

test("select the newest 200 links after filtering by date, sources and device exclusions", async t => {
  const db = connectDatabase()
  t.after(() => db.$disconnect())
  const prefix = randomUUID()
  const a = prefix + "-a", b = prefix + "-b"
  const now = new Date("2026-01-04T00:00:00Z")
  const cutoff = new Date("2026-01-01T00:00:00Z")
  const rollback = new Error("Roll back test data")

  await assert.rejects(db.$transaction(async tx => {
    async function add(name: string, date: Date | null, providers: string[]) {
      const url = "https://example.org/" + prefix + "/" + name
      await tx.article.create({ data: {
        articleKey: url, url, headline: name, publishedAt: date, firstFetchedAt: now,
        sources: { create: providers.map(providerId => ({ providerId, sourceItemId: name })) },
      } })
    }
    await add("shared", null, [a, b])
    await add("boundary", cutoff, [a])
    await add("expired", new Date(+cutoff - 1), [a])
    await add("future", new Date(+now + 1), [a])
    assert.deepEqual(await loadCandidates(tx, [], now), [])
    const stories = await loadCandidates(tx, [a], now)
    assert.deepEqual(stories.map(s => [s.headline, s.date]), [["shared", now], ["boundary", cutoff]])
    assert.deepEqual(stories[0].sources, [{ providerId: a, sourceItemId: "shared", score: null }])

    for (let i = 199; i >= 0; i--) {
      await add(String(i).padStart(3, "0"), new Date(+now - 1), [b])
    }
    const combined = await loadCandidates(tx, [a, b], now)
    assert.equal(combined.length, 200)
    assert.deepEqual(combined[0].sources.map(s => s.providerId), [a, b])
    assert.equal(combined[1].headline, "000")
    assert.equal(combined.at(-1)?.headline, "198")
    // Exclude the shared story and one queued link before limiting the results.
    const next = await loadCandidates(tx, [a, b], now, [combined[0].id, combined[1].id])
    assert.equal(next.length, 200)
    assert.equal(next[0].headline, "001")
    assert.equal(next.at(-2)?.headline, "199")
    assert.equal(next.at(-1)?.headline, "boundary")
    throw rollback
  }, { timeout: 30000 }), error => error === rollback)
})
