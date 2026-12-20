import type { Candidate } from "./candidates.ts"
import { prepareFeed } from "./collect.ts"
import type { FeedRequest } from "./feed-request.ts"
import { connectCache } from "./redis.ts"
import { markDisplayed } from "./shared.ts"
import { connectDatabase } from "./storage.ts"

export type FeedReply = {
  items: (Omit<Candidate, "articleKey" | "date"> & { date: string })[]
  historySaved: boolean
  retryAfterSeconds?: number
}

let database: ReturnType<typeof connectDatabase> | undefined

export async function deliverFeed(input: FeedRequest): Promise<FeedReply> {
  const { deviceId, sources, displayedIds, playingId, waitingIds } = input
  const cache = connectCache()
  if (!sources.length && !displayedIds.length) {
    await cache?.clearPicks(deviceId).catch(() => {})
    return { items: [], historySaved: true }
  }
  const db = database ??= connectDatabase()
  let historySaved = displayedIds.length === 0
  if (displayedIds.length && cache) {
    // Only the server decides when an ID expires. Duplicate reports have
    // the same expiry, even when a device retries after a lost response.
    const shown = await db.article.findMany({
      where: { id: { in: displayedIds } },
      select: { id: true, publishedAt: true, firstFetchedAt: true },
    })
    historySaved = await markDisplayed(cache, deviceId, shown.map(row => ({
      id: row.id, date: row.publishedAt ?? row.firstFetchedAt,
    }))).then(() => true, () => false)
  }

  // Even during a Redis outage, never send back the IDs in this request.
  // Current and waiting IDs are temporary, and never enter display history.
  const skip = [...displayedIds, ...waitingIds]
  if (playingId !== null) skip.push(playingId)
  const { ranked } = await prepareFeed(db, sources, cache, deviceId, skip)
  const items = ranked.map(({ id, headline, description, url, date, sources }) => ({
    id, headline, description, url, date: date.toISOString(), sources,
  }))
  if (items.length || !sources.length) return { items, historySaved }

  // Avoid an empty-feed retry loop. A source may still be refreshing on
  // another request, in which case there is no future check time yet.
  const states = await db.providerState.findMany({
    where: { providerId: { in: sources } }, select: { nextFetchAt: true },
  })
  const now = Date.now()
  const delay = states.length === sources.length
    ? Math.min(...states.map(row => (row.nextFetchAt?.getTime() ?? now) - now)) : 0
  const retryAfterSeconds = delay > 0 ? Math.ceil(delay / 1000) : 30
  return { items, historySaved, retryAfterSeconds }
}
