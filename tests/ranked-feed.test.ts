import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { DEFAULT_CONFIG } from "../packages/waitfeed/core/config"
import { createPoller } from "../packages/waitfeed/core/poller"
import { feedSnapshot, rotate } from "../packages/waitfeed/core/storage"
import type { FeedJob } from "../packages/waitfeed/core/feeds"

const story = (id: string, age = 0, source = "DEV") => ({
  id, title: "A new compiler release " + id, context: "Compiler improvements.",
  source, url: "https://example.org/" + id, time: Date.now() - age * 3600000,
})

it("resumes beyond repeated pages and still catches new arrivals at the top", async () => {
  const dir = await mkdtemp(join(tmpdir(), "waitfeed-pages-"))
  try {
    let now = Date.now()
    const poller = createPoller(dir, () => {}, () => now)
    const calls: number[] = []
    const job: FeedJob = {
      id: "GH", name: "GH", run: async () => ({ items: [] }),
      async page(page) {
        calls.push(page)
        const id = page === 4 ? "deep" : page === 1 && calls.length > 3 ? "new" : "repeat"
        return { items: [story(id, 96, "GH")], hasMore: page < 4 }
      },
    }
    await poller.check(DEFAULT_CONFIG, [job])
    now += 61000
    await poller.check(DEFAULT_CONFIG, [job])
    expect(calls).toEqual([1, 2, 3, 1, 4])
    expect(feedSnapshot(dir).cache.items.map(it => it.id).sort()).toEqual(["deep", "new", "repeat"])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it("checks for new hits, advances past repeats and falls back only when rankings run dry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "waitfeed-ranked-"))
  try {
    let now = Date.now()
    const calls: string[] = []
    const poller = createPoller(dir, () => {}, () => now)
    const job: FeedJob = {
      id: "DEV", name: "DEV", run: async () => ({ items: [] }),
      async page(page, mode) {
        calls.push(mode + page)
        if (mode === "wider") return { items: [story("older", 48)], hasMore: false }
        if (mode === "latest") return { items: [story("backup")], hasMore: false }
        return { items: [story("first"), story("next" + page)], hasMore: page < 3 }
      },
    }
    await poller.check(DEFAULT_CONFIG, [job])
    expect(calls).toEqual(["popular1", "popular2", "popular3", "wider1"])
    expect(feedSnapshot(dir).cache.items).toHaveLength(5)
    rotate(dir, DEFAULT_CONFIG, true, now)
    rotate(dir, DEFAULT_CONFIG, true, now + 20000)
    now += 61000
    await poller.check(DEFAULT_CONFIG, [job])
    expect(calls.at(-1)).toBe("latest1")
    expect(feedSnapshot(dir).cache.items.map(it => it.id).sort()).toEqual(
      ["backup", "first", "next1", "next2", "next3", "older"])
  } finally { await rm(dir, { recursive: true, force: true }) }
})
