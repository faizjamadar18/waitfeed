import { backendOrigin, requestFeed, type BackendStory } from "./backend-client"
import { sourceEnabled, type WaitFeedConfig } from "./config"
import { itemKey } from "./item-key"
import { backendSnapshot, publishSnapshots, rotate, saveBackend } from "./storage"
import { visibleStory } from "./ticker"

const MAX_AGE = 72 * 60 * 60_000
const RECHECK_ON_RETURN = 15 * 60_000
const CAP = 90
type Snapshot = ReturnType<typeof backendSnapshot>

function savedStories(snapshot: Snapshot, cfg: WaitFeedConfig, now: number) {
  const saved: BackendStory[] = []
  for (const item of snapshot.cache.items) {
    const key = itemKey(item)
    const date = item.time ?? snapshot.firstFetchedAt.get(key) ?? 0
    if (!snapshot.history.glanced[key] && (date < now - MAX_AGE || date > now || !visibleStory(item, cfg))) continue
    saved.push({ item, serverId: snapshot.serverIds.get(key) ?? 0 })
  }
  return saved
}

function progress(snapshot: Snapshot) {
  let playingId: number | null = null
  const waitingIds: number[] = []
  for (const [key, id] of snapshot.serverIds) {
    if (snapshot.protectedKeys.has(key)) playingId = id
    else if (!snapshot.history.glanced[key]) waitingIds.push(id)
  }
  return { displayedIds: snapshot.displayedIds, playingId, waitingIds }
}

// Preserve the current card and waiting order, even when the timer advanced
// during the request. Match links from local mode to their new server IDs.
function append(snapshot: Snapshot, cfg: WaitFeedConfig, incoming: BackendStory[], at: number) {
  const saved = savedStories(snapshot, cfg, at)
  const seen = snapshot.history.glanced
  const byLink = new Map(saved.map(row => [itemKey(row.item), row]))
  const ids = new Set([...snapshot.serverIds.values(), ...snapshot.displayedIds])
  const added: BackendStory[] = []
  for (const row of incoming) {
    const key = itemKey(row.item)
    if (seen[key] || ids.has(row.serverId) || !row.item.time || row.item.time < at - MAX_AGE ||
        row.item.time > at || !visibleStory(row.item, cfg)) continue
    const previous = byLink.get(key)
    ids.add(row.serverId)
    if (previous) {
      previous.serverId ||= row.serverId
      continue
    }
    byLink.set(key, row)
    added.push(row)
  }

  const overflow = saved.length + added.length - CAP
  if (overflow > 0) {
    const oldest = saved.map(row => itemKey(row.item)).filter(key => seen[key] && !snapshot.protectedKeys.has(key))
      .sort((a, b) => seen[a] - seen[b])
    const remove = new Set(oldest.slice(0, overflow))
    return saved.filter(row => !remove.has(itemKey(row.item))).concat(added).slice(0, CAP)
  }
  return saved.concat(added)
}

export function createBackendPoller(dir: string, changed: () => void, log: (line: string) => void,
  send = requestFeed, now = Date.now) {
  let pending: AbortController | undefined
  let selection: string | undefined
  let active = false
  let retryAt = 0
  let nextCardAt = 0
  let checkOnReturn = false

  function pause() {
    active = false
    pending?.abort()
  }

  function update(cfg: WaitFeedConfig, working: boolean) {
    const at = now()
    if (!working) {
      pause()
      return rotate(dir, cfg, false, at)
    }
    const sources = ["HN", "DEV", "GH", "R/PROG", "TechCrunch", "The Verge"].filter(id => sourceEnabled(id, cfg))
    let origin: string
    try {
      origin = backendOrigin()
    } catch {
      pause()
      log("Invalid WAITFEED_BACKEND_URL")
      return rotate(dir, cfg, true, at)
    }
    // Existing unprefixed selections belong to the local development server.
    const hosted = origin.startsWith("https:")
    const key = (hosted ? origin + "|" : "") + sources.join(",")
    if (key !== selection) {
      pending?.abort()
      retryAt = 0
      selection = key
    } else if (active && at < nextCardAt && (!retryAt || at < retryAt)) {
      // Frequent status checks for the same card need no queue/history scan.
      const state = rotate(dir, cfg, true, at)
      if (state.nextAt === nextCardAt) return state
    }
    const before = backendSnapshot(dir, key)
    if (!active && at - before.checkedAt >= RECHECK_ON_RETURN) checkOnReturn = true
    active = true
    const saved = savedStories(before, cfg, at)
    if (saved.length !== before.cache.items.length) {
      saveBackend(dir, saved, before.selection ?? key, before.checkedAt)
      publishSnapshots(dir, cfg)
    }
    const state = rotate(dir, cfg, true, at)
    nextCardAt = state.nextAt ?? 0
    if (pending || at < retryAt) return state
    if (!sources.length && (!before.selection || before.selection === key)) return state
    const snapshot = backendSnapshot(dir)
    const waiting = snapshot.cache.items.filter(item => {
      const link = itemKey(item)
      return !snapshot.protectedKeys.has(link) && !snapshot.history.glanced[link]
    })
    if (snapshot.selection === key && !checkOnReturn && waiting.length >= 3) return state

    const controller = pending = new AbortController()
    // A sleeping Render service can need about a minute to start.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(hosted ? 90_000 : 30_000)])
    void send(dir, sources, progress(snapshot), signal).then(reply => {
      if (controller.signal.aborted) return
      signal.throwIfAborted()
      const finished = now()
      const latest = backendSnapshot(dir)
      const stories = append(latest, cfg, reply.stories, finished)
      saveBackend(dir, stories, key, finished, reply.stories)
      publishSnapshots(dir, cfg)
      checkOnReturn = false
      // Every refill resends recent display IDs, including any unacknowledged
      // during an outage. Throttle empty or duplicate-only deliveries.
      const added = stories.some(row => !latest.firstFetchedAt.has(itemKey(row.item)))
      retryAt = added ? 0 : finished + (reply.retryAfterSeconds ?? 30) * 1000
    }).catch(error => {
      if (controller.signal.aborted) return
      retryAt = now() + (error?.retryAfterSeconds ?? 10) * 1000
      log("Backend feed unavailable, retry scheduled")
    }).finally(() => {
      pending = undefined
      nextCardAt = 0
      changed()
    })
    return state
  }

  return { update, pause, get busy() { return !!pending }, get retryAt() { return retryAt } }
}
