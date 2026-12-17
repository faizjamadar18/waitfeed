// Shared cache helpers and legacy single-cycle runner. The daemon schedules
// providers independently in poller.ts. Network calls stay outside SQLite.
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { appendFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { ChannelKey, WaitFeedConfig } from "./config"
import { CHANNEL_KEYS, channelForSource } from "./config"
import type { EnrichOptions } from "./enrich"
import type { FetchAllResult } from "./feeds"
import { isStoryable } from "./llm"
import { groupItems, type ReaderState } from "./reader-state"
import { dropJunk, dropNonEnglish, preferredSource, retainMerge } from "./ticker"
import type { FeedItem } from "./types"

/** How long a fresh cache suppresses fetching: 30 minutes per feed cycle. */
const REFRESH_MS_DEFAULT = 30 * 60 * 1000
/** Cache cap: previous items survive refresh cycles (retainMerge) until here. */
const CACHE_ITEMS_DEFAULT = 90
/** Retention window: dead channels or LLM hiccups never empty the ticker. */
const RETAIN_TTL_MS = 36 * 60 * 60 * 1000
/** Page-visit budget for enrichment on headline hosts (story hosts stop at
 * the target instead). */
const ENRICH_PER_CYCLE = 24
/** Runtime story target — story hosts stop enriching the moment this many
 * story-complete cards exist (the visible pool for the rotating ticker). */
export const STORY_TARGET = 60
/** A crashed refresher loses ownership after this interval. */
const LOCK_TTL_MS = 10 * 60 * 1000
/** Reader low-water: when fewer than this many on-screen-unread items remain
 * the queue is about to run dry — refill it from the back before the reader
 * ever sees an empty panel. */
const LOW_WATER_UNREAD = 5
/** Floor between two fetches (rate limit): a low-water refill may never hit
 * the sources faster than this, however fast the reader drains. */
const MIN_TOPUP_GAP_MS = 60 * 1000

export interface CacheFile {
  items: FeedItem[]
  fetchedAt: number
  /** LLM story per item URL, grown over refresh cycles (story hosts only). */
  summaries: Record<string, { text: string; at: number }>
  /** Story hosts: true when generation is unavailable → whole-view headline
   * mode. Headline hosts: pinned true. */
  llmUnavailable: boolean
}

/** What the story writer gets to persist incremental story writes. A small
 * patch lets a host carry ITS private keys (a freshly created digest session
 * id) into the shared document without dropping anything of other hosts'. */
export interface CacheIo {
  saveCache(patch?: Record<string, unknown>): Promise<void>
}

export type StoryWriter = (cache: CacheFile, items: FeedItem[], io: CacheIo) => Promise<void>

export interface PipelineDeps {
  /** Absolute path of the shared cache document. */
  cachePath: string
  loadConfig: () => Promise<WaitFeedConfig>
  fetchFeeds: (
    sources: Partial<Record<ChannelKey, boolean>>,
    rssUrls: string[],
  ) => Promise<FetchAllResult>
  enrich: (
    items: FeedItem[],
    opts?: EnrichOptions,
  ) => Promise<number>
  /** Omit on headline-only hosts (Antigravity). */
  writeStories?: StoryWriter
  /** Injectable clock (tests). */
  now?: () => number
  /** Injectable refresh window (tests). */
  refreshMs?: number
  /** Injectable cache cap (tests). */
  maxItems?: number
  /** Diagnostics sink — one line per cycle event. */
  log?: (line: string) => void
}

export const emptyCache = (): CacheFile => ({
  items: [],
  fetchedAt: 0,
  summaries: {},
  llmUnavailable: true,
})

/**
 * Read the shared cache document. Throws on a missing/corrupt file — callers
 * that want a best-effort default must catch. Unknown keys are preserved and
 * handed back so a host's private fields (OpenCode's digestSessionID) never
 * get dropped by a shared rewrite.
 */
export async function readCacheDoc(path: string): Promise<{ cache: CacheFile; extra: Record<string, unknown> }> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>
  const cache: CacheFile = {
    items: Array.isArray(parsed.items) ? (parsed.items as FeedItem[]) : [],
    fetchedAt: typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : 0,
    summaries:
      parsed.summaries && typeof parsed.summaries === "object"
        ? (parsed.summaries as CacheFile["summaries"])
        : {},
    llmUnavailable: parsed.llmUnavailable === true,
  }
  const extra: Record<string, unknown> = { ...parsed }
  delete extra.items
  delete extra.fetchedAt
  delete extra.summaries
  delete extra.llmUnavailable
  return { cache, extra }
}

/** Atomic (tmp + rename) write of the shared cache document. */
export async function writeCacheDoc(path: string, cache: CacheFile, extra: Record<string, unknown> = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify({ ...extra, ...cache }, null, 2), "utf8")
  await rename(tmp, path)
}

/** How many on-screen-eligible items are story-complete right now. Items
 * without a usable description are permanently plain and never count. */
export function storyReady(cache: CacheFile, items: FeedItem[]): number {
  return items.filter((it) => isStoryable(it) && !!cache.summaries[it.url]?.text).length
}

/** How many items the reader has NOT been brought yet — the low-water signal.
 * It mirrors the reader's own on-screen rule exactly: story hosts offer only
 * story-complete items, and a channel the user switched off (RSS always
 * shows) never counts. A missing/corrupt ledger loads as "everything unread"
 * — it under-counts marks, never over-counts — so a real on-screen backlog is
 * never mistaken for a dry pool. */
export function countUnread(
  state: ReaderState,
  cache: CacheFile,
  cfg: WaitFeedConfig,
  storyHost: boolean,
): number {
  const on = new Set(CHANNEL_KEYS.filter((k) => cfg.sources[k]))
  const offered = storyHost ? cache.items.filter((it) => !!cache.summaries[it.url]?.text) : cache.items
  const visible = offered.filter((it) => {
    if (it.source === "RSS") return true
    const key = channelForSource(it.source)
    return key !== undefined && on.has(key)
  })
  return groupItems(visible, state).upcoming.length
}

/**
 * A failed cycle logs the error and leaves the last committed feed available.
 * Ownership expires even if the process exits without releasing it.
 */
export async function runPipeline(deps: PipelineDeps): Promise<void> {
  // OpenCode imports the logger in this module before the Node helper starts.
  const { claimRefresh, commitRefresh, publishSnapshots, releaseRefresh } = await import("./storage")
  const now = deps.now ?? (() => Date.now())
  const refreshMs = deps.refreshMs ?? REFRESH_MS_DEFAULT
  const maxItems = deps.maxItems ?? CACHE_ITEMS_DEFAULT
  const log = deps.log ?? (() => {})
  const dir = dirname(deps.cachePath)
  let token: string | undefined
  try {
    const claim = claimRefresh(dir, now(), LOCK_TTL_MS)
    if (!claim) return
    token = claim.token
    const { cache, extra, history, firstFetchedAt } = claim
    // Config re-read every cycle: reader toggles apply at the next fetch
    // without any restart, and disabled channels are never contacted.
    const cfg = await deps.loadConfig()
    cache.items = cache.items.map(it => preferredSource(it, cfg))
    publishSnapshots(dir, cfg)
    const age = now() - cache.fetchedAt
    if (cache.items.length > 0 && age < refreshMs) {
      // Queue refill: as soon as the reader is nearly out of unseen items we
      // fetch again to top the queue up from the back — prompt, but never
      // faster than the floor so the sources stay polite.
      const unread = countUnread(
        history,
        cache,
        cfg,
        deps.writeStories !== undefined,
      )
      if (unread < LOW_WATER_UNREAD && age >= MIN_TOPUP_GAP_MS) {
        log(`cycle: low-water refill (${unread} unread, age ${Math.round(age / 1000)}s)`)
      } else {
        log(`cycle: fresh skip (age ${Math.round(age / 1000)}s, ${unread} unread)`)
        return
      }
    }
    // Story hosts re-probe the LLM layer on every fresh cycle; headline
    // hosts (no writer) are structurally locked to headline mode.
    cache.llmUnavailable = !deps.writeStories

    const { groups, status } = await deps.fetchFeeds(cfg.sources, cfg.rssUrls)
    if (status.length && status.every(s => s.error !== undefined)) {
      commitRefresh(dir, token, now(), status)
      log("cycle: all providers failed, retaining the last successful feed")
      return
    }
    // English-only, cheapest-first: right after the merge, BEFORE enrich —
    // foreign items (fresh or already saved in the cache) cost no digest
    // work and reach no host. See ticker.dropNonEnglish.
    const merged = dropNonEnglish(
      retainMerge(cache.items, groups.flat(), {
        ttlMs: RETAIN_TTL_MS, cap: maxItems, now: now(), history, firstFetchedAt, protectedKeys: claim.protectedKeys,
      }),
    )
    if (deps.writeStories) {
      // Story mode shows ONLY story-complete items, so enrichment keeps a
      // live check: it must not spend page visits past the visible target.
      await deps.enrich(merged, { slotsLeft: () => STORY_TARGET - storyReady(cache, merged) })
    } else {
      await deps.enrich(merged, { maxFetch: ENRICH_PER_CYCLE })
    }
    const items = dropJunk(merged)
    const channelLine = status
      .map((s) => `${s.name} ${s.count}${s.error ? ` (FAILED: ${s.error})` : ""}`)
      .join(" · ")
    log(
      `pipeline: ${items.length} in play · ${channelLine || "no channel returned"} · ` +
        `${storyReady(cache, items)} stories ready of ${STORY_TARGET}`,
    )
    cache.items = items
    cache.fetchedAt = now()
    let reports = status
    const save = async (patch: Record<string, unknown> = {}): Promise<void> => {
      Object.assign(extra, patch)
      commitRefresh(dir, claim.token, now(), reports, { cache, firstFetchedAt })
      reports = []
      publishSnapshots(dir, cfg, { ...extra, summaries: cache.summaries, llmUnavailable: cache.llmUnavailable })
    }
    await save() // headline data lands now; the host reveals items as stories arrive

    if (deps.writeStories) {
      await deps.writeStories(cache, items, { saveCache: save })
    }
  } catch (err) {
    log(`cycle FAILED: ${(err as Error)?.message ?? String(err)}`)
  } finally {
    if (token) {
      try {
        releaseRefresh(dir, token)
      } catch (err) {
        log(`cycle release FAILED: ${(err as Error).message}`)
      }
    }
  }
}

/** Best-effort diagnostics log shareable by every host (probe.log). */
export function makeProbeLog(dataDir: string): (line: string) => Promise<void> {
  const file = join(dataDir, "probe.log")
  return async (line: string): Promise<void> => {
    try {
      const size = await stat(file).then((s) => s.size).catch(() => 0)
      if (size > 100_000) await writeFile(file, "", "utf8")
      await appendFile(file, `${new Date().toISOString()} ${line}\n`, "utf8").catch(() => {})
    } catch {
      // diagnostics must never break the plugin
    }
  }
}
