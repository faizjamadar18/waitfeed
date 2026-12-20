import { itemKey } from "../packages/waitfeed/core/item-key.ts"
import { hasForeignScript, isContextDuplicate } from "../packages/waitfeed/core/ticker.ts"
import { publicDescription } from "./description.ts"
import { readSources, sourceIds } from "./sources.ts"
import { connectDatabase, removeExpired, saveArticles } from "./storage.ts"
import { deviceId } from "../packages/waitfeed/core/device-id.ts"
import { loadCandidates } from "./candidates.ts"
import { connectCache, type NewsCache } from "./redis.ts"
import { devicePicks, withSourceLock, type Check } from "./shared.ts"

type Database = ReturnType<typeof connectDatabase>

async function fillDescriptions(db: Database, keys: string[]) {
  if (!keys.length) return
  const rows = await db.article.findMany({
    where: { articleKey: { in: keys }, description: null },
    select: { id: true, url: true, headline: true }, orderBy: { id: "desc" }, take: 24,
  })
  for (let start = 0; start < rows.length; start += 6) {
    await Promise.all(rows.slice(start, start + 6).map(async row => {
      const text = await publicDescription(row.url)
      if (!text || hasForeignScript(text) || isContextDuplicate(row.headline, text)) return
      await db.article.updateMany({ where: { id: row.id, description: null }, data: { description: text } })
    }))
  }
}

// Read the schedule after acquiring the lock. Redis expiration alone
// never triggers a download from a provider.
async function refreshSource(db: Database, providerId: string, owns: () => Promise<boolean>): Promise<Check | undefined> {
  const old = await db.providerState.findUnique({ where: { providerId } })
  if (old?.nextFetchAt && old.nextFetchAt.getTime() > Date.now()) {
    return { nextCheck: old.nextFetchAt.getTime() }
  }
  if (!await owns()) return
  const [result] = await readSources([providerId], old ? [old] : [])
  if (!result || !await owns()) return
  const { items, state } = result
  // Parallel sources may update the same links. Take row locks in a common order.
  items.sort((a, b) => Buffer.compare(Buffer.from(itemKey(a)), Buffer.from(itemKey(b))))
  await db.$transaction(async tx => {
    await saveArticles(tx, items)
    await tx.providerState.upsert({
      where: { providerId }, create: { providerId, ...state }, update: state,
    })
  })

  const missing = items.filter(item => {
    if (item.context || !["HN", "DEV", "GH"].includes(providerId)) return false
    const host = new URL(item.url).hostname
    return !/(^|\.)(reddit\.com|redd\.it|techcrunch\.com|theverge\.com|arstechnica\.com|news\.ycombinator\.com)\.?$/i.test(host)
  })
  // Headlines are already saved, even if every page preview times out.
  await fillDescriptions(db, missing.map(itemKey))
  return { nextCheck: state.nextFetchAt.getTime(), stories: items.length, failures: state.failures }
}

export async function prepareFeed(db: Database, requested: readonly string[], cache: NewsCache | undefined,
  device: string, waiting: readonly number[] = []) {
  if (!device) throw new Error("A device ID is required")
  const ids = [...new Set(requested)]
  const allowed = sourceIds()
  if (ids.some(id => !allowed.includes(id))) throw new Error("Unknown or disabled news source")
  const reports: { providerId: string, downloaded: number, failures: number }[] = []
  const picks = await devicePicks(cache, device, ids, waiting, async (excluded, refresh) => {
    if (cache && refresh) {
      const checks = await Promise.all(ids.map(id =>
        withSourceLock(cache, id, owns => refreshSource(db, id, owns))))
      checks.forEach((check, i) => {
        if (check?.stories !== undefined) {
          reports.push({ providerId: ids[i], downloaded: check.stories, failures: check.failures ?? 0 })
        }
      })
      if (reports.length) await removeExpired(db)
    }
    return loadCandidates(db, ids, new Date(), excluded)
  })
  return { ...picks, reports }
}

if (import.meta.main) {
  const db = connectDatabase()
  try {
    const args = process.argv.slice(2)
    const enabled = sourceIds()
    if (args.some(id => !enabled.includes(id))) {
      console.error("Choose from the enabled sources", enabled.join(", "))
      process.exitCode = 1
    } else {
      const ids = args.length ? args : enabled
      const cache = connectCache()
      if (cache) {
        const { reports, ranked, via } = await prepareFeed(db, ids, cache, await deviceId())
        if (reports.length) console.table(reports)
        console.log(ranked.length, "ranked stories for this computer", via)
        if (reports.some(r => r.failures)) process.exitCode = 1
      } else {
        // Preserve the standalone collection command for local development.
        const checks = await Promise.all([...new Set(ids)].map(async id => ({
          providerId: id, ...await refreshSource(db, id, async () => true),
        })))
        if (checks.some(c => c.stories !== undefined)) await removeExpired(db)
        console.table(checks)
        if (checks.some(c => c.failures)) process.exitCode = 1
      }
    }
  } catch (error) {
    console.error("Collection failed. Check PostgreSQL, Redis settings and selected sources.", (error as Error).name)
    process.exitCode = 1
  } finally {
    await db.$disconnect()
  }
}
