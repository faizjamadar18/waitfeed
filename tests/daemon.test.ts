import { expect, it } from "vitest"
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createServer } from "node:net"
import { once } from "node:events"
import { DEFAULT_CONFIG, HOST_IDS } from "../packages/waitfeed/core/config"
import { rotate, providerStates, saveProvider, feedSnapshot, publishSnapshots } from "../packages/waitfeed/core/storage"
import { endpoint, requestFeed, stopDaemon } from "../packages/waitfeed/core/daemon-client"
import { createPoller } from "../packages/waitfeed/core/poller"

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "waitfeed-shared-"))
  const items = ["a","b","c"].map(id => ({ id, source: "HN", title: "News " + id, url: "https://example.com/" + id }))
  await writeFile(join(dir, "cache.json"), JSON.stringify({ items, fetchedAt: Date.now() }))
  return dir
}

it("retires subscriptions on upgrade without losing shared stories or public history", async () => {
  const dir = await fixture()
  try {
    const [personal, shared, played] = feedSnapshot(dir).cache.items
    const db = new DatabaseSync(join(dir, "waitfeed.db"))
    try {
      db.prepare("UPDATE article_sources SET source='RSS', provider_id='RSS:old' WHERE article_key=?").run(personal.url)
      db.prepare("INSERT INTO article_sources VALUES (?, 'RSS:old', 'RSS', 'old', NULL)").run(shared.url)
      db.exec("INSERT INTO provider_state(provider_id) VALUES ('RSS:old'), ('HN')")
      db.prepare("INSERT INTO rotation_state VALUES(1, ?, NULL)").run(personal.url)
      for (const item of [personal, played]) {
        db.prepare("INSERT INTO display_history VALUES (?, ?)").run(item.url, Date.now())
      }
    } finally { db.close() }
    const disabled = { ...DEFAULT_CONFIG, sources: { ...DEFAULT_CONFIG.sources, hn: false } }
    for (let i = 0; i < 2; i++) {
      publishSnapshots(dir, disabled)
      const snapshot = feedSnapshot(dir)
      expect(snapshot.protectedKeys.size).toBe(0)
      expect(Object.keys(snapshot.history.glanced)).toEqual([played.url])
      expect([...providerStates(dir).keys()]).toEqual(["HN"])
      expect(snapshot.cache.items.map(it => it.id)).toEqual([shared.id, played.id])
      expect(await readFile(join(dir, "cache.json"), "utf8")).not.toContain("RSS")
      expect(rotate(dir, disabled, true, Date.now()).current).toBeNull()
    }
    expect(rotate(dir, DEFAULT_CONFIG, true, Date.now()).current?.id).toBe(shared.id)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it("publishes fast sources first, shares requests, and retries only the failing provider", async () => {
  const dir = await fixture()
  try {
    let now = Date.now()
    const poller = createPoller(dir, () => {}, () => now)
    rotate(dir, DEFAULT_CONFIG, true, now)
    saveProvider(dir, "HN", { failures: 0, etag: "old" })
    let fail!: (error: Error) => void
    const slow = new Promise<never>((_, reject) => { fail = reject })
    let calls = 0
    const jobs = [
      { id: "DEV", name: "DEV", run: () => { calls++; return slow } },
      { id: "HN", name: "HN", run: async () => ({
        items: Array.from({ length: 6 }, (_, i) => ({
          id: "new" + i, title: "Fresh news " + i, source: "HN", url: "https://example.org/" + i,
          time: i === 5 ? now - 48 * 3600000 : now - i, context: "An article with its own description.",
        })), etag: "new",
      }) },
    ]
    const first = poller.check(DEFAULT_CONFIG, jobs)
    await new Promise(resolve => setImmediate(resolve))
    expect(feedSnapshot(dir).cache.items[0].id).toBe("new0")
    expect(feedSnapshot(dir).cache.items.some(it => it.id === "new5")).toBe(false)
    expect(rotate(dir, DEFAULT_CONFIG, true, now + 1000).current?.id).toBe("a")
    expect(rotate(dir, DEFAULT_CONFIG, true, now + 20000).current?.id).toBe("new0")
    await poller.check(DEFAULT_CONFIG, jobs)
    expect(calls).toBe(1)
    fail(new Error("offline"))
    await first
    expect(providerStates(dir).get("DEV")?.nextFetchAt).toBe(now + 60000)
    expect(providerStates(dir).get("HN")?.nextFetchAt).toBe(now + 300000)
    now += 60000
    await poller.check(DEFAULT_CONFIG, jobs)
    expect(calls).toBe(2)
    expect(providerStates(dir).get("DEV")?.nextFetchAt).toBe(now + 120000)
    now += 240000
    let sent: string | undefined
    await createPoller(dir, () => {}, () => now).check(DEFAULT_CONFIG, [{
      id: "HN", name: "HN", run: async validators => {
        sent = validators?.etag
        return { unchanged: true, items: [] }
      },
    }])
    expect(sent).toBe("new")
    expect(feedSnapshot(dir).cache.items[0].id).toBe("new0")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it("refills a short queue early without bypassing a provider's retry delay", async () => {
  const dir = await fixture()
  try {
    let now = Date.now()
    const poller = createPoller(dir, () => {}, () => now)
    let calls = 0
    const jobs = [{ id: "GH", name: "GH", run: async () => {
      calls++
      throw Object.assign(new Error("limited"), { retryAfterMs: 180000 })
    } }]
    await poller.check(DEFAULT_CONFIG, jobs)
    expect(calls).toBe(0)
    now += 60000
    await poller.check(DEFAULT_CONFIG, jobs)
    expect(calls).toBe(1)
    now += 120000
    await poller.check(DEFAULT_CONFIG, jobs)
    expect(calls).toBe(1)
    expect(feedSnapshot(dir).cache.items).toHaveLength(3)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it("advances once, keeps the last card through idle and records only completed cards", async () => {
  const dir = await fixture()
  try {
    const at = Date.now()
    const tick = (ms: number, active = true) => rotate(dir, DEFAULT_CONFIG, active, at + ms)
    expect(tick(0).current?.id).toBe("a")
    const state = { failures: 1, nextFetchAt: at + 60000, etag: "v1" }
    saveProvider(dir, "HN", state)
    expect(providerStates(dir).get("HN")).toMatchObject(state)
    expect(feedSnapshot(dir).protectedKeys.has("https://example.com/a")).toBe(true)
    expect(tick(11999).nextAt).toBe(at + 12000)
    for (let i = 0; i < 4; i++) expect(tick(12000).current?.id).toBe("b")
    expect(tick(17000, false).current).toBeNull()
    expect(tick(100000).current?.id).toBe("b")
    const history = JSON.parse(await readFile(join(dir, "reader-state.json"), "utf8"))
    expect(Object.keys(history.glanced)).toEqual(["https://example.com/a"])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it("waits for new stories after exhaustion and remembers displayed links for a week", async () => {
  const dir = await fixture()
  try {
    const now = Date.now()
    const start = now - 6 * 86400000
    const tick = (at: number) => rotate(dir, DEFAULT_CONFIG, true, at)
    expect(tick(start).current?.id).toBe("a")
    expect(tick(start + 20000).current?.id).toBe("b")
    expect(tick(start + 40000).current?.id).toBe("c")
    expect(tick(start + 60000)).toEqual({ current: null, nextAt: null })
    expect(tick(now).current).toBeNull()
    expect(feedSnapshot(dir).protectedKeys.size).toBe(0)
    expect(Object.keys(feedSnapshot(dir).history.glanced)).toHaveLength(3)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it("stops an upgrade if the old daemon fails to confirm shutdown", async () => {
  const dir = await fixture()
  const server = createServer(socket => socket.once("data", () => socket.end("broken")))
  try {
    await stopDaemon(dir)
    server.listen(endpoint(dir))
    await once(server, "listening")
    await expect(stopDaemon(dir)).rejects.toThrow()
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it("all hosts starting together share one process and pause only after the last one leaves", async () => {
  const dir = await fixture()
  const clients = HOST_IDS.map(host => ({ host, id: "same" }))
  try {
    // The previous daemon stopped during B. Time offline must not finish B.
    const before = Date.now() - 120000
    rotate(dir, DEFAULT_CONFIG, true, before)
    expect(rotate(dir, DEFAULT_CONFIG, true, before + 20000).current?.id).toBe("b")
    const replies = await Promise.all(clients.map(client => requestFeed(dir, { ...client, state: "working" })))
    expect(new Set(replies.map(r => r.pid)).size).toBe(1)
    expect(replies.map(r => r.current?.id)).toEqual(clients.map(() => "b"))
    const leave = (i: number) => requestFeed(dir, { ...clients[i], state: "idle" })
    for (let i = 0; i < clients.length - 1; i++) expect((await leave(i)).current?.id).toBe("b")
    expect((await leave(clients.length - 1)).current).toBeNull()
  } finally {
    await stopDaemon(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
