// WaitFeed channels — all free, all keyless.
// Each job reports its own result or throws so the daemon can retry it independently.
import Parser from "rss-parser"
import type { ChannelKey } from "./config"
import type { FeedItem } from "./types"
import { decodeEntities, stripHtmlTags, truncateSentence } from "./ticker.ts"

const UA = "waitfeed/2.0 (local terminal ticker)"
const TIMEOUT_MS = 10_000
/** Longest stored description. The cut (truncateSentence) always lands on a
 * complete sentence, so stored data never ends mid-sentence. The display
 * layer wraps what it gets — it never re-saves the text. */
const CONTEXT_MAX = 600
/** Cap item requests after fetching the HN list of story IDs. */
export const HN_LOOK = 90
const PAGE_SIZE = 30

export interface PageResult {
  items: FeedItem[]
  hasMore: boolean
}

const rss = new Parser()

export interface Validators {
  etag?: string
  lastModified?: string
  lastSuccessAt?: number
}

export interface FeedResult extends Validators {
  items: FeedItem[]
  unchanged?: boolean
}

export interface FeedJob {
  id: string
  name: string
  run: (validators?: Validators) => Promise<FeedResult>
  page?: (page: number, mode: "popular" | "wider" | "latest", knownIds: Set<string>) => Promise<PageResult>
}

async function request(url: string, validators: Validators = {}, publisher = false) {
  const headers = new Headers({ "User-Agent": UA })
  if (publisher) {
    headers.set("User-Agent", "WaitFeed/2.0 (+https://waitfeed.dev)")
    headers.set("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml")
  }
  if (validators.etag) headers.set("If-None-Match", validators.etag)
  if (validators.lastModified) headers.set("If-Modified-Since", validators.lastModified)
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: publisher ? "error" : "follow" })
  if (res.ok || res.status === 304) return res
  void res.body?.cancel().catch(() => {})
  const retry = res.headers.get("Retry-After")
  const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? "") - Date.now()
  const reset = res.headers.get("X-RateLimit-Remaining") === "0"
    ? Number(res.headers.get("X-RateLimit-Reset")) * 1000 - Date.now() : 0
  const retryAfterMs = Math.max(Number.isFinite(delay) ? delay : 0, Number.isFinite(reset) ? reset : 0, 0)
  throw Object.assign(new Error("HTTP " + res.status), { retryAfterMs })
}

function job(id: string, url: string, parse: (res: Response) => Promise<FeedItem[]>, publisher = false): FeedJob {
  return { id, name: id, async run(validators = {}) {
    const res = await request(url, validators, publisher)
    const unchanged = res.status === 304
    return {
      items: unchanged ? [] : await parse(res),
      unchanged,
      etag: res.headers.get("ETag") ?? (unchanged ? validators.etag : undefined),
      lastModified: res.headers.get("Last-Modified") ?? (unchanged ? validators.lastModified : undefined),
    }
  } }
}

interface HNItem {
  id: number
  type?: string
  title?: string
  url?: string
  /** Self-post body (Ask/Show HN) — real description text, keyless. */
  text?: string
  time?: number
  score?: number
}

async function hnItems(ids: number[]): Promise<FeedItem[]> {
  const items: HNItem[] = []
  let failure: unknown
  for (let i = 0; i < ids.length; i += 8) {
    const batch = await Promise.allSettled(ids.slice(i, i + 8).map(async id => {
      const item = await request(`https://hacker-news.firebaseio.com/v0/item/${id}.json`)
      return await item.json() as HNItem
    }))
    for (const result of batch) {
      if (result.status === "fulfilled") items.push(result.value)
      else if (result.reason?.retryAfterMs) throw result.reason
      else failure = result.reason
    }
    if (batch.every(r => r.status === "rejected")) break
  }
  if (!items.length && failure) throw failure
  return items.flatMap(v => {
    if (!v?.title || v.type === "job") return []
    const selfText = v.text ? stripHtmlTags(decodeEntities(v.text)) : ""
    return [{
      id: `hn-${v.id}`,
      source: "HN",
      title: v.title,
      url: v.url ?? `https://news.ycombinator.com/item?id=${v.id}`,
      context: selfText.length >= 15 ? truncateSentence(selfText, CONTEXT_MAX) : undefined,
      time: v.time ? v.time * 1000 : undefined,
      score: v.score,
    }]
  })
}

interface DevArticle {
  id?: number
  title?: string
  description?: string
  url?: string
  published_at?: string
  positive_reactions_count?: number
}

function devItems(arts: DevArticle[]): FeedItem[] {
  return arts.flatMap((a) => {
    if (!a.title || !a.url) return []
    return [{
      id: `dev-${a.id ?? a.url}`,
      source: "DEV",
      title: a.title,
      url: a.url,
      context: a.description?.trim() ? truncateSentence(a.description.trim(), CONTEXT_MAX) : undefined,
      time: a.published_at ? Date.parse(a.published_at) : undefined,
      score: a.positive_reactions_count,
    }]
  })
}

interface GitHubSearch {
  total_count: number
  items: Array<{
    id: number
    full_name: string
    description?: string | null
    html_url: string
    pushed_at?: string
    stargazers_count?: number
  }>
}

function githubItems(data: GitHubSearch): FeedItem[] {
  return data.items.flatMap((r) => {
    const desc = (r.description ?? "").trim()
    // Title stays the bare repo name; the description becomes the context line.
    // Bare names (no description) get dropped later unless enrichment rescues them.
    return [{
      id: `gh-${r.id}`,
      source: "GH",
      title: r.full_name,
      url: r.html_url,
      context: desc ? truncateSentence(desc, CONTEXT_MAX) : undefined,
      time: r.pushed_at ? Date.parse(r.pushed_at) : undefined,
      score: r.stargazers_count,
    }]
  })
}

/** Reddit publishes the programming channel as Atom. */
async function redditItems(res: Response, count: number): Promise<FeedItem[]> {
  const feed = await rss.parseString(await res.text())
  return feed.items.flatMap((e) => {
    const title = e.title?.trim()
    const link = e.link?.trim()
    if (!title || !link) return []
    const snippet = e.contentSnippet?.replace(/\s+/g, " ").trim()
    // Reddit's Atom "content" is just "submitted by /u/x [link] [comments]" —
    // no real description, so leave context undefined (title-only line).
    const useful = snippet && !/^submitted by \//i.test(snippet) ? truncateSentence(snippet, CONTEXT_MAX) : undefined
    return [{
      id: `r/prog-${(e as { id?: string }).id ?? link}`,
      source: "R/PROG",
      title,
      url: link,
      context: useful,
      time: e.isoDate ? Date.parse(e.isoDate) : undefined,
      score: undefined,
    }]
  }).slice(0, count)
}

function hnJob(count = HN_LOOK): FeedJob {
  const base = "https://hacker-news.firebaseio.com/v0"
  // Each poll creates fresh jobs. Keep the ranking stable while slicing this poll's pages.
  const lists = new Map<string, number[]>()
  return {
    ...job("HN", base + "/newstories.json", async res => hnItems((await res.json() as number[]).slice(0, count))),
    async page(page, mode, knownIds) {
      if (mode === "wider") return { items: [], hasMore: false }
      let ids = lists.get(mode)
      if (!ids) {
        const list = mode === "popular" ? "topstories" : "newstories"
        ids = await (await request(`${base}/${list}.json`)).json() as number[]
        lists.set(mode, ids)
      }
      const end = page * PAGE_SIZE
      const pending = ids.slice(end - PAGE_SIZE, end).filter(id => !knownIds.has(`hn-${id}`))
      return { items: await hnItems(pending), hasMore: end < ids.length }
    },
  }
}

function devJob(count = PAGE_SIZE): FeedJob {
  const base = "https://dev.to/api/articles"
  return {
    ...job("DEV", `${base}/latest?per_page=${count}`, async res => devItems(await res.json() as DevArticle[])),
    async page(page, mode, knownIds) {
      const path = mode === "latest" ? "/latest?" : `?top=${mode === "popular" ? 1 : 3}&`
      const res = await request(`${base}${path}page=${page}&per_page=${PAGE_SIZE}`)
      const rows = await res.json() as DevArticle[]
      return { items: devItems(rows).filter(it => !knownIds.has(it.id)), hasMore: rows.length === PAGE_SIZE }
    },
  }
}

function githubJob(count = PAGE_SIZE): FeedJob {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  function search(now: number) {
    const q = `created:>${day(now - 7 * 86_400_000)} stars:>50`
    return `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${count}`
  }
  return {
    id: "GH", name: "GH",
    run(validators) {
      const now = Date.now()
      // GitHub's rolling search has a different URL each UTC day.
      const sameDay = validators?.lastSuccessAt && day(validators.lastSuccessAt) === day(now)
      return job("GH", search(now), async res => githubItems(await res.json() as GitHubSearch))
        .run(sameDay ? validators : undefined)
    },
    async page(page, mode, knownIds) {
      const offset = (page - 1) * count
      if (mode !== "popular" || offset >= 1000) return { items: [], hasMore: false }
      const res = await request(`${search(Date.now())}&page=${page}`)
      const data = await res.json() as GitHubSearch
      const items = githubItems(data).slice(0, 1000 - offset).filter(it => !knownIds.has(it.id))
      return { items, hasMore: offset + count < Math.min(data.total_count, 1000) }
    },
  }
}

function redditJob(count = 25) {
  return job("R/PROG", "https://www.reddit.com/r/programming/.rss", res => redditItems(res, count))
}

// Only the backend opts into these feeds. Keep the original link and use
// the feed summary, never the full article embedded in Atom content.
export function publisherJobs(): FeedJob[] {
  return [
    ["TechCrunch", "https://techcrunch.com/feed/"],
    ["The Verge", "https://www.theverge.com/rss/index.xml"],
  ].map(([source, url]) => job(source, url, async res => {
    const feed = await rss.parseString(await res.text())
    return feed.items.slice(0, PAGE_SIZE).flatMap(item => {
      const link = item.link?.trim()
      if (!link || URL.parse(link)?.origin !== new URL(url).origin || !item.title) return []
      const summary = source === "The Verge" ? item.summary : item.content
      return [{
        source, id: item.guid || link, title: item.title, url: link,
        context: summary || undefined, time: item.isoDate ? Date.parse(item.isoDate) : undefined,
      }]
    })
  }, true))
}

export async function hackerNews(count?: number) { return (await hnJob(count).run()).items }
export async function devTo(count?: number) { return (await devJob(count).run()).items }
export async function githubTrending(count?: number) { return (await githubJob(count).run()).items }
export async function redditTech(count?: number) { return (await redditJob(count).run()).items }

export function feedJobs(enabled?: Partial<Record<ChannelKey, boolean>>): FeedJob[] {
  const jobs: FeedJob[] = []
  if (enabled?.hn !== false) jobs.push(hnJob())
  if (enabled?.devto !== false) jobs.push(devJob())
  if (enabled?.github !== false) jobs.push(githubJob())
  if (enabled?.reddit !== false) jobs.push(redditJob())
  return jobs
}

/** Per-channel outcome for diagnostics: a count of 0 with an error means the
 * channel was contacted and failed; Disabled channels are simply absent. */
export interface ChannelStatus {
  name: string
  providerId?: string
  count: number
  error?: string
}

export interface FetchAllResult {
  groups: FeedItem[][]
  status: ChannelStatus[]
}

/** Compatibility wrapper for callers that need one combined result.
 * The daemon uses feedJobs directly so each response can publish immediately. */
export async function fetchAllFeeds(enabled?: Partial<Record<ChannelKey, boolean>>): Promise<FetchAllResult> {
  const jobs = feedJobs(enabled)
  const results = await Promise.allSettled(jobs.map(async j => (await j.run()).items))
  const groups: FeedItem[][] = []
  const status: ChannelStatus[] = []
  results.forEach((r, i) => {
    const { name, id } = jobs[i]
    const providerId = id === name ? undefined : id
    if (r.status === "fulfilled") {
      groups.push(r.value)
      status.push({ name, providerId, count: r.value.length })
    } else {
      groups.push([])
      status.push({
        name,
        providerId,
        count: 0,
        error: (r.reason as Error)?.message ?? String(r.reason),
      })
    }
  })
  return { groups, status }
}
