import { feedJobs, publisherJobs, type FeedResult } from "../packages/waitfeed/core/feeds.ts"
import { providerIntervalMs, providerRetryMs } from "../packages/waitfeed/core/feed-timing.ts"
import { dropJunk, dropNonEnglish, type FeedItem } from "../packages/waitfeed/core/ticker.ts"
import { itemKey } from "../packages/waitfeed/core/item-key.ts"

type PreviousCheck = {
  providerId: string
  nextFetchAt: Date | null
  failures: number
  lastSuccessAt?: Date | null
  etag?: string | null
  lastModified?: string | null
}

function clean(items: FeedItem[]) {
  const unique = new Map<string, FeedItem>()
  const candidates = items.slice(0, 30).filter(item => typeof item.title === "string")
  for (const item of dropJunk(dropNonEnglish(candidates))) {
    const link = URL.parse(item.url)
    if (!link || !/^https?:\/\//i.test(item.url) || link.username || link.password ||
        !link.hostname.includes(".") || /[\s\p{Cc}\\]/u.test(item.url)) continue
    if (/\p{Cc}/u.test(item.title + item.id)) continue
    if (item.time && item.time < Date.now() - 7 * 86_400_000) continue
    if (item.context) item.context = item.context.replace(/[\p{Cc}]+/gu, " ").trim()
    if (item.score !== undefined && (!Number.isInteger(item.score) || Math.abs(item.score) > 2147483647)) {
      item.score = undefined
    }
    const key = itemKey(item)
    if (!unique.has(key)) unique.set(key, item)
  }
  return [...unique.values()]
}

// Only a server operator can enable Reddit after approval for the built-in feed.
const serverJobs = () => [...feedJobs(), ...publisherJobs()]
const approved = () => process.env.WAITFEED_REDDIT_APPROVED === "true"
export const sourceIds = () => serverJobs().map(job => job.id).filter(id => id !== "R/PROG" || approved())

export async function readSources(requested: readonly string[], states: PreviousCheck[], redditApproved = approved()) {
  const jobs = serverJobs()
  if (requested.some(id => !jobs.some(job => job.id === id))) {
    throw new Error("Unknown news source")
  }
  const previous = new Map(states.map(state => [state.providerId, state]))
  const due = jobs.filter(({ id }) => requested.includes(id) &&
    (id !== "R/PROG" || redditApproved) &&
    (previous.get(id)?.nextFetchAt?.getTime() ?? 0) <= Date.now())

  return Promise.all(due.map(async job => {
    const providerId = job.id
    const old = previous.get(providerId)
    try {
      // Revisit the first popular page so a known story can gain points.
      // GitHub already sorts by stars and supports conditional requests.
      const result: FeedResult = job.page && (providerId === "HN" || providerId === "DEV")
        ? await job.page(1, "popular", new Set())
        : await job.run({
          lastSuccessAt: old?.lastSuccessAt?.getTime(),
          etag: old?.etag ?? undefined, lastModified: old?.lastModified ?? undefined,
        })
      const state = {
        failures: 0, lastSuccessAt: new Date(),
        nextFetchAt: new Date(Date.now() + providerIntervalMs(providerId)),
        etag: result.etag ?? null, lastModified: result.lastModified ?? null,
      }
      return { providerId, items: clean(result.items), state }
    } catch (error) {
      const failures = (old?.failures ?? 0) + 1
      const nextFetchAt = new Date(Date.now() + providerRetryMs(failures, error))
      return { providerId, items: [], state: { failures, nextFetchAt } }
    }
  }))
}
