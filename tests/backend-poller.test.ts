import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { DEFAULT_CONFIG, HOST_IDS, saveConfig } from "../packages/waitfeed/core/config"
import { runDaemon } from "../packages/waitfeed/core/daemon"
import { requestFeed as session, stopDaemon } from "../packages/waitfeed/core/daemon-client"
import { createBackendPoller } from "../packages/waitfeed/core/backend-poller"
import { backendSnapshot, saveBackend, recordMarks, saveProvider } from "../packages/waitfeed/core/storage"
import type { requestFeed } from "../packages/waitfeed/core/backend-client"

const cfg = { ...DEFAULT_CONFIG, backend: true, sources: { hn: true, github: false, reddit: false, devto: false } }
let dir: string
let now: number
beforeEach(() => {
  vi.stubEnv("WAITFEED_BACKEND_URL", "http://127.0.0.1:3001")
  dir = mkdtempSync(join(tmpdir(), "waitfeed-refill-"))
  now = Date.now()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})
function story(serverId: number, age = 0) {
  return { serverId, item: { id: "hn-" + serverId, title: "Story " + serverId, source: "HN",
    url: "https://example.org/" + serverId, time: now - age } }
}
const saved = () => backendSnapshot(dir).cache.items.map(item => item.id)
const make = (send: typeof requestFeed) => createBackendPoller(dir, () => {}, () => {}, send, () => now)
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it("ignores idle refreshes and shares one backend request across the four host connections", async () => {
  await saveConfig(cfg, dir)
  const pending = deferred<Response>()
  const fetcher = vi.fn<typeof fetch>(() => pending.promise)
  vi.stubGlobal("fetch", fetcher)
  const stopped = runDaemon(dir, () => {})
  const clients = HOST_IDS.map(host => ({ host, id: "session" }))
  try {
    await session(dir, { ...clients[0], state: "refresh" })
    expect(fetcher).not.toHaveBeenCalled()
    const active = () => Promise.all(clients.map(c => session(dir, { ...c, state: "working" })))
    expect((await active()).every(card => card.current === null)).toBe(true)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    expect(fetcher.mock.calls[0][0]).toBe("http://127.0.0.1:3001/v1/feed")
    pending.resolve(Response.json({ historySaved: true, items: [1,2,3,4].map(id => ({
      id, headline: "News " + id, url: "https://example.org/" + id, date: new Date(now).toISOString(),
      sources: [{ providerId: "HN", sourceItemId: "hn-" + id, score: 10 }],
    })) }))
    await vi.waitFor(() => expect(saved()).toHaveLength(4))
    expect((await active()).map(card => card.current?.id)).toEqual(clients.map(() => "hn-1"))
    expect(fetcher).toHaveBeenCalledTimes(1)
  } finally {
    await stopDaemon(dir)
    await stopped
    vi.unstubAllGlobals()
  }
})

it("refreshes on origin changes without sending the previous server's IDs or losing local progress", async () => {
  saveBackend(dir, [1, 2, 3, 4, 5].map(id => story(id)), "HN", now)
  await recordMarks(dir, { glanced: { [story(1).item.url]: now } })
  const send = vi.fn<typeof requestFeed>().mockResolvedValue({
    stories: [{ ...story(6), serverId: 1 }, { ...story(1), serverId: 7 }], historySaved: true,
  })
  const timeout = vi.spyOn(AbortSignal, "timeout")
  vi.stubEnv("WAITFEED_BACKEND_URL", "https://feed.example.org/")
  const poller = make(send)
  expect(poller.update(cfg, true).current?.id).toBe("hn-2")
  expect(send.mock.calls[0][2]).toEqual({ displayedIds: [], playingId: null, waitingIds: [] })
  expect(timeout).toHaveBeenCalledWith(90_000)
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(saved()).toEqual(["hn-1", "hn-2", "hn-3", "hn-4", "hn-5", "hn-6"])
  expect(backendSnapshot(dir).displayedIds).toEqual([7])
  vi.stubEnv("WAITFEED_BACKEND_URL", "https://feed.example.org")
  make(send).update(cfg, true)
  expect(send).toHaveBeenCalledTimes(1)
  vi.stubEnv("WAITFEED_BACKEND_URL", "http://127.0.0.1:3001")
  const local = make(send)
  expect(local.update(cfg, true).current?.id).toBe("hn-2")
  expect(send.mock.calls[1][2]).toEqual({ displayedIds: [], playingId: null, waitingIds: [] })
  expect(timeout).toHaveBeenCalledWith(30_000)
  await vi.waitFor(() => expect(local.busy).toBe(false))
})

it("starts one refill at two waiting, preserves the timer and rechecks history after a slow reply", async () => {
  saveBackend(dir, [4, 3, 2, 1].map(id => story(id)), "HN", now)
  const pending = deferred<Awaited<ReturnType<typeof requestFeed>>>()
  const send = vi.fn<typeof requestFeed>(() => pending.promise)
  const poller = make(send)
  expect(poller.update(cfg, true).current?.id).toBe("hn-4")
  expect(send).not.toHaveBeenCalled()
  now += 20_000
  expect(poller.update(cfg, true).current?.id).toBe("hn-3")
  expect(send.mock.calls[0][2]).toEqual({ displayedIds: [4], playingId: 3, waitingIds: [2, 1] })
  now += 20_000
  const playing = poller.update(cfg, true)
  expect(playing.current?.id).toBe("hn-2")
  expect(send).toHaveBeenCalledTimes(1)
  now += 10_000
  pending.resolve({ stories: [3, 2, 1, 8, 8, 7].map(id => story(id)), historySaved: false })
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(poller.update(cfg, true)).toEqual(playing)
  expect(saved()).toEqual(["hn-4", "hn-3", "hn-2", "hn-1", "hn-8", "hn-7"])
  expect(make(send).update(cfg, true).current?.id).toBe("hn-2")
  expect(send).toHaveBeenCalledTimes(1)
})

it("pauses while idle, drops expired news on resume and keeps usable news offline", async () => {
  saveBackend(dir, [story(8, 72 * 3600000 - 1000), ...[1, 2, 3, 4].map(id => story(id))], "HN", now)
  const send = vi.fn<typeof requestFeed>().mockRejectedValue(new Error("offline"))
  const poller = make(send)
  expect(poller.update(cfg, true).current?.id).toBe("hn-8")
  expect(poller.update(cfg, false).current).toBeNull()
  now += 3600000
  poller.update(cfg, false)
  expect(send).not.toHaveBeenCalled()
  expect(poller.update(cfg, true).current?.id).toBe("hn-1")
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(send).toHaveBeenCalledTimes(1)
  expect(saved()).toEqual(["hn-1", "hn-2", "hn-3", "hn-4"])
  now += 73 * 3600000
  expect(poller.update(cfg, true).current).toBeNull()
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(saved()).toEqual([])
})

it("obeys empty-feed retry times and discards a reply after the last session stops", async () => {
  const pending = deferred<Awaited<ReturnType<typeof requestFeed>>>()
  const send = vi.fn<typeof requestFeed>().mockResolvedValueOnce({ stories: [], historySaved: true, retryAfterSeconds: 90 })
    .mockReturnValue(pending.promise)
  const poller = make(send)
  expect(poller.update(cfg, true).current).toBeNull()
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  now += 89_000
  poller.update(cfg, true)
  expect(send).toHaveBeenCalledTimes(1)
  now += 1000
  poller.update(cfg, true)
  poller.update(cfg, false)
  expect(send.mock.calls[1][3].aborted).toBe(true)
  pending.resolve({ stories: [story(9)], historySaved: true })
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(saved()).toEqual([])
})

it("evicts the oldest completed cards first and remembers their links past the 90-card limit", async () => {
  const items = Array.from({length: 90}, (_, i) => story(i + 1))
  saveBackend(dir, items, "HN", now)
  await recordMarks(dir, { glanced: Object.fromEntries(items.slice(0, 87).map(({item}, i) => [item.url, now - 90 + i])) })
  const poller = make(async () => ({ stories: [story(91), story(92), story(1)], historySaved: true }))
  expect(poller.update(cfg, true).current?.id).toBe("hn-88")
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(saved()).toHaveLength(90)
  expect(saved()[0]).toBe("hn-3")
  expect(saved().slice(-5)).toEqual(["hn-88", "hn-89", "hn-90", "hn-91", "hn-92"])
  expect(backendSnapshot(dir).displayedIds).toContain(1)
})

it("keeps the two local stories already waiting when backend mode is enabled", async () => {
  const items = [1, 2, 3].map(id => story(id, id).item)
  saveProvider(dir, "HN", { failures: 0 }, { items, fetchedAt: now, firstFetchedAt: new Map() })
  const poller = make(async () => ({ stories: [story(3), story(5), story(4)], historySaved: true }))
  expect(poller.update(cfg, true).current?.id).toBe("hn-1")
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(saved()).toEqual(["hn-1", "hn-2", "hn-3", "hn-5", "hn-4"])
  expect(backendSnapshot(dir).serverIds.get(story(3).item.url)).toBe(3)
})

it("reports a previously local link on retry so the server can move past a duplicate batch", async () => {
  await recordMarks(dir, { glanced: { [story(7).item.url]: now } })
  const send = vi.fn<typeof requestFeed>()
    .mockResolvedValueOnce({ stories: [story(7)], historySaved: true })
    .mockResolvedValueOnce({ stories: [story(9)], historySaved: true })
  const poller = make(send)
  poller.update(cfg, true)
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(saved()).toEqual([])
  now += 30_000
  poller.update(cfg, true)
  await vi.waitFor(() => expect(poller.busy).toBe(false))
  expect(send.mock.calls[1][2].displayedIds).toEqual([7])
  expect(saved()).toEqual(["hn-9"])
})
