import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { requestFeed } from "../packages/waitfeed/core/backend-client"

let dir: string
beforeEach(async () => {
  vi.stubEnv("WAITFEED_BACKEND_URL", undefined)
  dir = await mkdtemp(join(tmpdir(), "waitfeed-client-"))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

const story = {
  id: 8, headline: "Shared story", description: "A summary", url: "https://example.org/8",
  date: "2026-12-20T00:00:00.000Z",
  sources: [
    { providerId: "HN", sourceItemId: "hn-3", score: 0 },
    { providerId: "The Verge", sourceItemId: "verge-4", score: null },
  ],
}
const progress = { displayedIds: [1], playingId: 2, waitingIds: [3] }
const sources = ["HN", "The Verge"]
const signal = new AbortController().signal

it("posts to the configured HTTPS origin without following redirects", async () => {
  vi.stubEnv("WAITFEED_BACKEND_URL", "https://feed.example.org/")
  const fetcher = vi.fn().mockResolvedValue(Response.json({ items: [], historySaved: true }))
  vi.stubGlobal("fetch", fetcher)
  await requestFeed(dir, sources, progress, signal)
  expect(fetcher).toHaveBeenCalledWith("https://feed.example.org/v1/feed",
    expect.objectContaining({ method: "POST", redirect: "error" }))
})

it("rejects invalid backend origins before sending progress", async () => {
  const fetcher = vi.fn()
  vi.stubGlobal("fetch", fetcher)
  for (const origin of ["http://feed.example.org", "https://user:pass@feed.example.org",
    "https://feed.example.org/path", "https://feed.example.org?key=value", "https://feed.example.org#section", "broken"]) {
    vi.stubEnv("WAITFEED_BACKEND_URL", origin)
    await expect(requestFeed(dir, sources, progress, signal)).rejects.toThrow("WAITFEED_BACKEND_URL")
  }
  expect(fetcher).not.toHaveBeenCalled()
})

it("sends only device, sources and progress and keeps ranked stories and all badges", async () => {
  const second = { ...story, id: 4, description: null, url: "https://example.org/4", sources: [
    { providerId: "The Verge", sourceItemId: "verge-7", score: null },
  ] }
  const fetcher = vi.fn().mockResolvedValue(Response.json({ items: [story, second], historySaved: true }))
  vi.stubGlobal("fetch", fetcher)
  const input = { ...progress, privatePath: dir }
  const result = await requestFeed(dir, sources, input, signal)
  const [url, options] = fetcher.mock.calls[0]
  expect(url).toBe("https://waitfeed-backend.onrender.com/v1/feed")
  expect(options).toMatchObject({ method: "POST", redirect: "error", signal })
  expect(new Headers(options.headers).get("content-type")).toBe("application/json")
  const deviceId = await readFile(join(dir, "device-id"), "utf8")
  expect(JSON.parse(options.body)).toEqual({ deviceId, sources, ...progress })
  expect(result.historySaved).toBe(true)
  expect(result.stories).toMatchObject([
    { serverId: 8, item: {
      id: "hn-3", source: "HN", score: 0, title: story.headline, context: story.description,
      time: Date.parse(story.date), url: story.url, sources: [
        { providerId: "HN", source: "HN", id: "hn-3", score: 0 },
        { providerId: "The Verge", source: "The Verge", id: "verge-4" },
      ],
    } },
    { serverId: 4, item: { id: "verge-7", source: "The Verge" } },
  ])
  expect(result.stories[1].item.score).toBeUndefined()
})

it("passes on retry times and never acknowledges failed uploads", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [], historySaved: false, retryAfterSeconds: 45 }))
    .mockResolvedValueOnce(new Response(null, { status: 503, headers: { "Retry-After": "30" } })))
  expect(await requestFeed(dir, sources, progress, signal)).toEqual({
    stories: [], historySaved: false, retryAfterSeconds: 45,
  })
  await expect(requestFeed(dir, sources, progress, signal)).rejects.toMatchObject({ retryAfterSeconds: 30 })
})

it("keeps malformed or unsafe replies out of terminal snapshots", async () => {
  for (const patch of [
    { url: "file:///etc/hosts" }, { headline: "News\x1b[2J" }, { id: -3 }, { date: "invalid" },
    { sources: [{ providerId: "DEV", sourceItemId: "dev-3", score: 2 }] },
  ]) {
    vi.stubGlobal("fetch", async () => Response.json({ items: [{ ...story, ...patch }], historySaved: true }))
    await expect(requestFeed(dir, sources, progress, signal)).rejects.toThrow()
  }
})
