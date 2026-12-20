import { afterEach, expect, it, vi } from "vitest"
import { feedJobs, fetchAllFeeds } from "../packages/waitfeed/core/feeds"
import { normalizeConfig } from "../packages/waitfeed/core/config"

afterEach(() => { vi.unstubAllGlobals() })

it("pages a single HN ranking and skips known stories before fetching details", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("/topstories.json")) return Response.json(Array.from({ length: 32 }, (_, i) => i + 1))
    if (url.endsWith("/newstories.json")) return Response.json([66])
    const id = Number(url.match(/item\/(\d+)/)?.[1])
    return Response.json({ id, title: "Story", type: id === 31 ? "job" : "story" })
  })
  vi.stubGlobal("fetch", fetcher)
  const [hn] = feedJobs()
  const known = new Set(Array.from({ length: 30 }, (_, i) => `hn-${i + 1}`))
  expect(await hn.page!(1, "popular", known)).toEqual({ items: [], hasMore: true })
  expect(await hn.page!(2, "popular", known)).toMatchObject({ items: [{ id: "hn-32" }], hasMore: false })
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(await hn.page!(1, "latest", known)).toMatchObject({ items: [{ id: "hn-66" }], hasMore: false })
})

it("requests paged DEV rankings, latest fallback and star-sorted GitHub results", async () => {
  const urls: URL[] = []
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(new URL(url))
    return Response.json(url.includes("github.com") ? { items: [] } : [])
  })
  const [, dev, gh] = feedJobs()
  for (const mode of ["popular", "wider", "latest"] as const) await dev.page!(2, mode, new Set())
  await gh.page!(3, "popular", new Set())
  expect(urls.map(u => u.searchParams.get("top"))).toEqual(["1", "3", null, null])
  expect(urls.map(u => u.searchParams.get("page"))).toEqual(["2", "2", "2", "3"])
  expect(urls[2].pathname).toBe("/api/articles/latest")
  expect(urls[3].searchParams.get("sort")).toBe("stars")
})

it("fetches newest HN stories with at most eight item requests in flight", async () => {
  let active = 0, peak = 0
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/newstories.json")) return Response.json(Array.from({ length: 17 }, (_, i) => i))
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return Response.json({ id: 42, title: "New headline", score: 123 })
  })
  const { items } = await feedJobs()[0].run()
  expect(peak).toBe(8)
  expect(items).toHaveLength(17)
  expect(items[0].score).toBe(123)
})

it("makes no requests when only retired subscriptions were enabled", async () => {
  const cfg = normalizeConfig({
    sources: { hn: false, devto: false, github: false, reddit: false },
    rssUrls: ["https://example.org/private"],
  })
  const fetcher = vi.fn()
  vi.stubGlobal("fetch", fetcher)
  expect(await fetchAllFeeds(cfg.sources)).toEqual({ groups: [], status: [] })
  expect(fetcher).not.toHaveBeenCalled()
})

it("reads Reddit Atom stories, revalidates unchanged feeds and honors retry delays", async () => {
  const jobs = feedJobs({ hn: false, devto: false, github: false, reddit: true })
  expect(jobs).toHaveLength(1)
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(`<feed xmlns="http://www.w3.org/2005/Atom">
      <entry><id>xyz</id><title>News</title><link href="https://example.org/1"/></entry>
    </feed>`, { headers: { ETag: '"v1"' } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "120" } }))
  vi.stubGlobal("fetch", fetcher)
  const result = await jobs[0].run()
  expect(fetcher.mock.calls[0][0]).toBe("https://www.reddit.com/r/programming/.rss")
  expect(result.items[0]).toMatchObject({ source: "R/PROG", title: "News", url: "https://example.org/1" })
  expect((await jobs[0].run(result)).unchanged).toBe(true)
  expect(new Headers(fetcher.mock.calls[1][1].headers).get("If-None-Match")).toBe('"v1"')
  await expect(jobs[0].run()).rejects.toMatchObject({ retryAfterMs: 120000 })
})
