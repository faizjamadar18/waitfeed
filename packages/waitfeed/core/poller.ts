import type { WaitFeedConfig } from "./config"
import { enrichMissing } from "./enrich"
import { feedJobs, type FeedJob, type FeedResult } from "./feeds"
import { itemKey } from "./item-key"
import { MAX_AGE_MS } from "./reader-state"
import { countUnread } from "./pipeline"
import { feedSnapshot, fillDescriptions, providerStates, publishSnapshots, saveProvider } from "./storage"
import { articleSources, dropJunk, dropNonEnglish, preferredSource, retainMerge } from "./ticker"
import type { FeedItem } from "./types"

const MINUTE = 60_000
const intervals: Record<string, number> = { HN: 5, DEV: 15, GH: 30, "R/PROG": 10 }
const DAY = 1440 * MINUTE
type Mode = "popular" | "wider" | "latest"

function lifetime(item: FeedItem) {
  return item.source === "GH" ? 7 * DAY : item.source === "DEV" ? 3 * DAY : MAX_AGE_MS
}

function lowQueue({ cache, history, protectedKeys }: ReturnType<typeof feedSnapshot>, cfg: WaitFeedConfig) {
  const items = cache.items.filter(it => !protectedKeys.has(itemKey(it))).map(it => preferredSource(it, cfg))
  return countUnread(history, { ...cache, items }, cfg, false) < 5
}

// Rankings move. Always recheck page one, then resume the deeper scan.
// The cursor is only a download hint. SQLite remembers repeats across restarts.
async function ranked(dir: string, job: FeedJob, mode: Mode, refill: boolean,
  cursors: Map<string, number>, now: number): Promise<FeedResult> {
  const { cache, history } = feedSnapshot(dir)
  const knownIds = new Set(cache.items.flatMap(it => articleSources(it).map(s => s.id)))
  const queued = new Set(cache.items.map(itemKey))
  const additions = new Set<string>()
  const items: FeedItem[] = []
  const key = job.id + ":" + mode
  let page = 1
  // Bound the work even if every page repeats or the provider never signals the end.
  for (let i = 0; i < (refill ? 3 : 1); i++) {
    const result = await job.page!(page, mode, knownIds)
    for (const it of dropJunk(dropNonEnglish(result.items))) {
      const url = itemKey(it)
      const age = mode === "popular" && job.id !== "GH" ? DAY : lifetime(it)
      if (it.time && now - it.time > age) continue
      if (history.glanced[url] || knownIds.has(it.id) || additions.has(url)) continue
      // A second provider for a queued URL adds provenance, not another card.
      if (!queued.has(url)) additions.add(url)
      knownIds.add(it.id)
      items.push(it)
    }
    if (!result.hasMore) {
      cursors.delete(key)
      break
    }
    page = page === 1 ? cursors.get(key) ?? 2 : page + 1
    cursors.set(key, page)
    if (additions.size >= 5) break
  }
  return { items }
}

// One per daemon. Each provider can publish while another is still downloading.
export function createPoller(dir: string, changed: () => void, now = Date.now, log?: (line: string) => void) {
  const running = new Set<string>()
  const cursors = new Map<string, number>()
  let enriching = false

  async function check(cfg: WaitFeedConfig, jobs: FeedJob[] = feedJobs(cfg.sources, cfg.rssUrls)) {
    const states = providerStates(dir)
    const snapshot = feedSnapshot(dir)
    const low = lowQueue(snapshot, cfg)
    const { cache } = snapshot
    const candidates = new Set<string>()
    const eligible = new Set<FeedJob>()

    async function refresh(job: FeedJob, mode: Mode) {
      const id = job.id
      if (running.has(id)) return
      const interval = (intervals[id] ?? 10) * MINUTE
      // Seed old JSON caches once. A new subscription must never inherit
      // the timestamp of an unrelated provider on subsequent checks.
      const old = states.get(id) ?? { failures: 0, lastSuccessAt: states.size || !cache.items.length ? undefined : cache.fetchedAt }
      const last = old.lastSuccessAt ?? 0
      const due = old.nextFetchAt ?? (last + interval)
      if (mode === "popular" && now() < due && (old.failures || !low || now() < last + MINUTE)) {
        if (!states.has(id)) saveProvider(dir, id, { ...old, nextFetchAt: due })
        return
      }

      running.add(id)
      try {
        const result = job.page
          ? await ranked(dir, job, mode, low, cursors, now())
          : await job.run(old)
        if (job.page && (id === "DEV" || id === "HN")) eligible.add(job)
        const at = now()
        const state = {
          failures: 0, lastSuccessAt: at, nextFetchAt: at + interval,
          etag: result.etag ?? (result.unchanged ? old.etag : undefined),
          lastModified: result.lastModified ?? (result.unchanged ? old.lastModified : undefined),
        }
        const fresh = job.page ? result.items : dropJunk(dropNonEnglish(result.items)).filter(it =>
          it.time === undefined || !Number.isFinite(it.time) || it.time >= at - MAX_AGE_MS)
        if (result.unchanged || !fresh.length) {
          saveProvider(dir, id, state)
          return
        }
        // No await between this read and save. A different source or the
        // shared timer may have changed the queue during the request.
        const latest = feedSnapshot(dir)
        const existing = new Map(latest.cache.items.map(it => [itemKey(it), it]))
        for (const it of fresh) {
          if (!Number.isSafeInteger(it.time)) it.time = undefined
          const key = itemKey(it)
          const previous = existing.get(key)
          it.context ||= previous?.context
          if (previous && latest.protectedKeys.has(key)) it.title = previous.title
          if (!it.context) candidates.add(key)
        }
        const items = retainMerge(latest.cache.items, fresh, {
          now: at, cap: 90, ttlMs: lifetime, history: latest.history,
          firstFetchedAt: latest.firstFetchedAt, protectedKeys: latest.protectedKeys,
        })
        saveProvider(dir, id, state, { items, firstFetchedAt: latest.firstFetchedAt, fetchedAt: at })
        publishSnapshots(dir, cfg)
        changed()
      } catch (error) {
        eligible.delete(job)
        const failures = old.failures + 1
        const retry = failures > 4 ? 30 : 2 ** (failures - 1)
        const delay = Math.max(retry * MINUTE, (error as { retryAfterMs?: number })?.retryAfterMs ?? 0)
        saveProvider(dir, id, { ...old, failures, nextFetchAt: now() + delay })
        log?.(job.name + " failed, retry in " + Math.ceil(delay / 1000) + "s: " + String(error))
      } finally {
        running.delete(id)
      }
    }
    await Promise.all(jobs.map(job => refresh(job, "popular")))
    // Give all enabled rankings a chance before adding lower-priority stories.
    for (const mode of ["wider", "latest"] as const) {
      if (!low || !eligible.size || !lowQueue(feedSnapshot(dir), cfg)) break
      const sources = [...eligible].filter(job => mode === "latest" || job.id === "DEV")
      await Promise.all(sources.map(job => refresh(job, mode)))
    }

    // Publish headlines first. Page descriptions can arrive later and must
    // never overwrite a newer story, reinsert a removed one or reset playback.
    if (!enriching && candidates.size) {
      enriching = true
      try {
        const missing = feedSnapshot(dir).cache.items.filter(it => candidates.has(itemKey(it)) && !it.context)
        if (await enrichMissing(missing, { maxFetch: 24 })) {
          fillDescriptions(dir, dropNonEnglish(missing))
          publishSnapshots(dir, cfg)
        }
      } finally { enriching = false }
    }
  }

  return { check, get busy() { return running.size > 0 || enriching } }
}
