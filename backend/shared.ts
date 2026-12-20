import { randomUUID } from "node:crypto"
import { MAX_AGE_MS, type Candidate } from "./candidates.ts"
import { rankCandidates } from "./ranking.ts"
import { LEASE_SECONDS, type NewsCache } from "./redis.ts"

export type Check = { nextCheck: number, stories?: number, failures?: number }
type Picks = ReturnType<typeof rankCandidates>
const BATCH_SIZE = 20

// Only downloads share a lock. Each computer makes its own selection.
export async function withSourceLock(
  cache: NewsCache, id: string, refresh: (owns: () => Promise<boolean>) => Promise<Check | undefined>,
) {
  const owner = randomUUID()
  const deadline = performance.now() + LEASE_SECONDS * 1000
  if (!await cache.acquire(id, owner).catch(() => false)) return
  try {
    const owns = async () => performance.now() + 10_000 < deadline &&
      await cache.owns(id, owner).catch(() => false)
    return await refresh(owns)
  } finally {
    // A crashed owner or a failed release cannot leave a permanent lock.
    await cache.release(id, owner).catch(() => {})
  }
}

// Use the original publication date (or first collection time) from PostgreSQL.
// Only an explicit display event should call this, never preparing a batch.
export async function markDisplayed(cache: NewsCache, device: string, shown: readonly Pick<Candidate, "id" | "date">[]) {
  const entries = shown.map(({ id, date }) => ({ id, expiresAt: date.getTime() + MAX_AGE_MS + 1 }))
  await cache.markDisplayed(device, entries.filter(entry => entry.expiresAt > Date.now()))
}

function available(raw: string, sites: string[], excluded: Set<number>, now: number): Picks {
  try {
    const batch = JSON.parse(raw) as { sites: string[], items: Picks }
    if (JSON.stringify(batch.sites) !== JSON.stringify(sites) ||
        !Array.isArray(batch.items) || batch.items.length > BATCH_SIZE) return []
    return batch.items.filter(row => {
      row.date = new Date(row.date)
      const age = now - row.date.getTime()
      return Number.isSafeInteger(row.id) && !excluded.has(row.id) && age >= 0 && age <= MAX_AGE_MS &&
        row.sources.length > 0 && row.sources.every(s => sites.includes(s.providerId))
    })
  } catch {
    return []
  }
}

export async function devicePicks(
  cache: NewsCache | undefined, device: string, requested: readonly string[], waiting: readonly number[],
  load: (excluded: number[], refresh: boolean) => Promise<Candidate[]>,
): Promise<{ ranked: Picks, via: "redis" | "prepared" | "postgres" | "disabled" }> {
  const sites = [...new Set(requested)].sort()
  if (!sites.length) {
    await cache?.clearPicks(device).catch(() => {})
    return { ranked: [], via: "disabled" }
  }

  const excluded = new Set(waiting)
  if (cache) {
    try {
      const [raw, displayed] = await Promise.all([
        cache.getPicks(device).catch(() => undefined), cache.displayed(device, Date.now()),
      ])
      for (const id of displayed) excluded.add(id)
      if (raw === undefined) {
        // A failed batch read can still leave usable display history.
        cache = undefined
      } else if (raw) {
        const ranked = available(raw, sites, excluded, Date.now())
        if (ranked.length) return { ranked, via: "redis" }
        await cache.clearPicks(device)
      }
    } catch {
      // Without Redis, read PostgreSQL and leave downloads for a later check.
      cache = undefined
    }
  }

  const candidates = await load([...excluded], !!cache)
  const ranked = rankCandidates(candidates, new Date()).slice(0, BATCH_SIZE)
  if (cache && ranked.length) {
    const value = JSON.stringify({ sites, items: ranked })
    const saved = await cache.savePicks(device, value).then(() => true, () => false)
    if (saved) return { ranked, via: "prepared" }
  }
  return { ranked, via: "postgres" }
}
