// SQLite is the source of truth. Hosts that cannot import node:sqlite read
// replaceable JSON snapshots. No connection is held while fetching news.
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { CacheFile } from "./pipeline"
import { emptyReaderState, HISTORY_TTL_MS, pruneState, type ReaderState } from "./reader-state"
import { articleSources, preferredSource, visibleStory } from "./ticker"
import type { WaitFeedConfig } from "./config"
import { itemKey } from "./item-key"
import type { FeedItem, FeedSource } from "./types"
import type { ChannelStatus } from "./feeds"

const schema = `
  CREATE TABLE articles (
    article_key TEXT PRIMARY KEY, url TEXT NOT NULL, headline TEXT NOT NULL,
    description TEXT, published_at INTEGER, first_fetched_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE article_sources (
    article_key TEXT REFERENCES articles ON DELETE CASCADE, provider_id TEXT,
    source TEXT NOT NULL, source_item_id TEXT NOT NULL, score INTEGER,
    PRIMARY KEY(article_key, provider_id)
  ) STRICT;
  CREATE TABLE display_history (
    article_key TEXT PRIMARY KEY, displayed_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE provider_state (
    provider_id TEXT PRIMARY KEY, last_success_at INTEGER, failures INTEGER NOT NULL DEFAULT 0,
    next_fetch_at INTEGER, etag TEXT, last_modified TEXT
  ) STRICT;
`

// Both modes have a last successful check. NULL selection indicates local
// mode, while an empty string means backend mode with every source off.
const feedSchema = `
  CREATE TABLE feed_state (
    id INTEGER PRIMARY KEY CHECK(id=1), selection TEXT, checked_at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO feed_state VALUES(1, NULL, 0);
  CREATE TABLE IF NOT EXISTS backend_articles (
    article_key TEXT PRIMARY KEY, server_id INTEGER, position INTEGER
  ) STRICT;
  PRAGMA user_version = 3;
`

function contents(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
  }
}

function legacySnapshot(path: string) {
  const raw = contents(path)
  if (raw === undefined) return {}
  // Keep the exact original even if it is malformed. Never replace a backup.
  try {
    writeFileSync(path + ".pre-sqlite", raw, { flag: "wx", mode: 0o600 })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
  }
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === "object" && !Array.isArray(value)) return value
  } catch { /* corrupt JSON used to mean an empty feed */ }
  return {}
}

function publish(path: string, value: unknown): void {
  const json = JSON.stringify(value)
  if (contents(path) === json) return
  const tmp = path + "." + randomUUID() + ".tmp"
  writeFileSync(tmp, json, { mode: 0o600 })
  try {
    renameSync(tmp, path)
  } catch (err) {
    unlinkSync(tmp)
    throw err
  }
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = work()
    db.exec("COMMIT")
    return result
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK")
    throw err
  }
}

// BEGIN IMMEDIATE holds other writers out while a second connection takes
// a consistent SQLite backup, including any committed WAL pages.
function upgrade(db: DatabaseSync, path: string, version: 1 | 2): void {
  const old = db.prepare("SELECT * FROM refresh_state WHERE id=1").get()
  if (old?.owner_token && Number(old.expires_at) > Date.now()) {
    throw new Error("A previous WaitFeed download is still running. Retry after it finishes.")
  }
  const source = new DatabaseSync(path, { readOnly: true })
  const backup = path + ".v" + version + ".bak"
  try {
    source.prepare("VACUUM INTO ?").run(existsSync(backup) ? backup + "." + randomUUID() : backup)
  } finally {
    source.close()
  }
  if (version === 1) db.exec(`
    ALTER TABLE articles DROP COLUMN position;
    CREATE TABLE display_history(article_key TEXT PRIMARY KEY, displayed_at INTEGER NOT NULL) STRICT;
    INSERT INTO display_history SELECT article_key, displayed_at FROM reading_history WHERE displayed_at IS NOT NULL;
    DROP TABLE reading_history;
    ALTER TABLE provider_state DROP COLUMN last_attempt_at;
    ALTER TABLE provider_state RENAME COLUMN next_check_at TO next_fetch_at;
    ALTER TABLE provider_state ADD COLUMN etag TEXT;
    ALTER TABLE provider_state ADD COLUMN last_modified TEXT;
  `)
  db.exec(feedSchema)
  db.prepare("UPDATE feed_state SET checked_at=?").run(old?.last_success_at ?? 0)
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='backend_state'").get()) {
    db.exec(`
      INSERT OR REPLACE INTO feed_state SELECT id,selection,checked_at FROM backend_state;
      DROP TABLE backend_state;
    `)
  }
  db.exec("DROP TABLE refresh_state")
}

// Old snapshots may still contain retired sources, including shared links.
function retireSubscriptions(db: DatabaseSync): void {
  const legacy = db.prepare(`
    SELECT 1 FROM article_sources WHERE source = 'RSS' OR provider_id GLOB 'RSS:*'
    UNION ALL
    SELECT 1 FROM provider_state WHERE provider_id = 'RSS' OR provider_id GLOB 'RSS[: ]*'
    LIMIT 1
  `).get()
  if (!legacy) return
  // Shared links keep their remaining public sources, place and history.
  db.exec(`
    DELETE FROM article_sources WHERE source = 'RSS' OR provider_id GLOB 'RSS:*';
    DELETE FROM provider_state WHERE provider_id = 'RSS' OR provider_id GLOB 'RSS[: ]*';
    DELETE FROM display_history WHERE article_key IN (
      SELECT article_key FROM articles
      WHERE NOT EXISTS (SELECT 1 FROM article_sources s WHERE s.article_key = articles.article_key)
    );
    DELETE FROM articles
      WHERE NOT EXISTS (SELECT 1 FROM article_sources s WHERE s.article_key = articles.article_key);
    DELETE FROM rotation_state
      WHERE NOT EXISTS (SELECT 1 FROM articles WHERE article_key = current_article_key);
  `)
}

function withStore<T>(dir: string, work: (db: DatabaseSync) => T, timeout = 3000): T {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, "waitfeed.db")
  const db = new DatabaseSync(path, { timeout })
  try {
    db.exec("PRAGMA foreign_keys = ON")
    return transaction(db, () => {
      const version = db.prepare("PRAGMA user_version").get()?.user_version
      if (version === 0) {
        db.exec(schema + feedSchema)
        const { items, fetchedAt } = legacySnapshot(join(dir, "cache.json"))
        const articles = Array.isArray(items) ? items.filter((it): it is FeedItem =>
          it && typeof it.url === "string" && typeof it.title === "string" &&
          typeof it.source === "string" && typeof it.id === "string") : []
        replaceArticles(db, articles, new Map(), Number.isSafeInteger(fetchedAt) ? fetchedAt : 0)
        const marks = legacySnapshot(join(dir, "reader-state.json"))
        mergeHistory(db, { glanced: marks.glanced ?? {} })
      } else if (version === 1 || version === 2) {
        upgrade(db, path, version)
      } else if (version !== 3) {
        throw new Error("Unsupported WaitFeed database version " + version)
      }
      db.exec(`CREATE TABLE IF NOT EXISTS rotation_state (
        id INTEGER PRIMARY KEY CHECK(id=1), current_article_key TEXT NOT NULL, started_at INTEGER
      ) STRICT`)
      retireSubscriptions(db)
      return work(db)
    })
  } finally {
    db.close()
  }
}

// Display history outlives an evicted article. A stale writer cannot
// replace a newer display time with an earlier one.
function mergeHistory(db: DatabaseSync, state: ReaderState): void {
  const upsert = db.prepare(`
    INSERT INTO display_history(article_key, displayed_at) VALUES (?, ?)
    ON CONFLICT(article_key) DO UPDATE SET displayed_at=max(displayed_at,excluded.displayed_at)
  `)
  for (const [key, at] of Object.entries(pruneState(state).glanced)) {
    if (Number.isSafeInteger(at)) upsert.run(key, at)
  }
}

function history(db: DatabaseSync): ReaderState {
  const expired = db.prepare("DELETE FROM display_history WHERE displayed_at <= ?").run(Date.now() - HISTORY_TTL_MS)
  if (expired.changes) pruneBackendIds(db)
  const state = emptyReaderState()
  for (const row of db.prepare("SELECT * FROM display_history").all()) {
    state.glanced[String(row.article_key)] = Number(row.displayed_at)
  }
  return state
}

export async function recordMarks(dir: string, marks: ReaderState, retryMs = 3000): Promise<void> {
  // Re-read after commit under a short write lock so a slower exporter
  // cannot publish an older generation over another session's changes.
  // Yield between retries rather than blocking OpenCode's input loop.
  const deadline = Date.now() + retryMs
  for (;;) {
    try {
      withStore(dir, db => mergeHistory(db, marks), 0)
      withStore(dir, db => publish(join(dir, "reader-state.json"), history(db)), 0)
      return
    } catch (err) {
      if ((err as { errcode?: number }).errcode !== 5 || Date.now() >= deadline) throw err
      await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 30))
    }
  }
}

function replaceArticles(
  db: DatabaseSync, items: FeedItem[], firstFetched: ReadonlyMap<string, number>,
  fetchedAt: number,
): void {
  clearBackendOrder(db)
  db.exec("DELETE FROM articles")
  const article = db.prepare("INSERT INTO articles VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(article_key) DO NOTHING")
  const origin = db.prepare("INSERT INTO article_sources VALUES (?, ?, ?, ?, ?) ON CONFLICT(article_key,provider_id) DO NOTHING")
  for (const it of items) {
    const key = itemKey(it)
    article.run(key, it.url, it.title, it.context ?? null, it.time ?? null, firstFetched.get(key) ?? fetchedAt)
    for (const ref of articleSources(it)) {
      origin.run(key, ref.providerId, ref.source, ref.id, ref.score ?? null)
    }
  }
  db.prepare("UPDATE feed_state SET checked_at=? WHERE id=1").run(fetchedAt)
}

function readFeed(db: DatabaseSync, legacyDir?: string) {
  const refs = new Map<string, FeedSource[]>()
  for (const row of db.prepare("SELECT * FROM article_sources ORDER BY rowid").all()) {
    const key = String(row.article_key)
    const list = refs.get(key) ?? []
    list.push({
      id: String(row.source_item_id), source: String(row.source), providerId: String(row.provider_id),
      score: row.score === null ? undefined : Number(row.score),
    })
    refs.set(key, list)
  }
  const firstFetchedAt = new Map<string, number>()
  const items: FeedItem[] = []
  for (const row of db.prepare(`
    SELECT a.* FROM articles a LEFT JOIN backend_articles b USING(article_key)
    ORDER BY b.position, a.published_at DESC, a.article_key ASC
  `).all()) {
    const key = String(row.article_key)
    firstFetchedAt.set(key, Number(row.first_fetched_at))
    const sources = refs.get(key)!
    const { id, source, score, providerId } = sources[0]
    items.push({
      id, source, score, title: String(row.headline), url: String(row.url),
      context: row.description === null ? undefined : String(row.description),
      time: row.published_at === null ? undefined : Number(row.published_at),
      providerId: providerId === source ? undefined : providerId,
      sources: sources.length > 1 ? sources : undefined,
    })
  }
  const row = db.prepare("SELECT checked_at FROM feed_state").get()!
  // Only legacy story-writer extensions live in the display snapshot.
  let fields: Record<string, unknown> = {}
  try {
    if (legacyDir) fields = JSON.parse(contents(join(legacyDir, "cache.json")) ?? "{}") ?? {}
  } catch { /* the feed itself is recoverable from SQLite */ }
  const { summaries: saved, llmUnavailable = true, ...extra } = fields as Partial<CacheFile>
  const summaries: CacheFile["summaries"] = {}
  for (const { url } of items) {
    if (saved?.[url]) summaries[url] = saved[url]
  }
  delete extra.items
  delete extra.fetchedAt
  const cache: CacheFile = { items, fetchedAt: Number(row.checked_at), summaries, llmUnavailable }
  return { cache, extra, firstFetchedAt }
}

function readSnapshot(db: DatabaseSync, legacyDir?: string) {
  const pinned = db.prepare("SELECT current_article_key FROM rotation_state").get()
  const protectedKeys = new Set(pinned ? [String(pinned.current_article_key)] : [])
  return { ...readFeed(db, legacyDir), history: history(db), protectedKeys }
}

export function feedSnapshot(dir: string) {
  return withStore(dir, db => readSnapshot(db))
}

function pruneBackendIds(db: DatabaseSync): void {
  db.exec(`DELETE FROM backend_articles WHERE position IS NULL
    AND article_key NOT IN (SELECT article_key FROM display_history)`)
}

function clearBackendOrder(db: DatabaseSync): boolean {
  if (!db.prepare("UPDATE feed_state SET selection=NULL, checked_at=0 WHERE selection IS NOT NULL").run().changes) return false
  db.exec("UPDATE backend_articles SET position=NULL WHERE position IS NOT NULL")
  pruneBackendIds(db)
  return true
}

export function useLocalFeed(dir: string): void {
  withStore(dir, db => {
    if (!clearBackendOrder(db)) return
    // Local mode removes the selection that identifies the owner of these IDs.
    db.exec("DELETE FROM backend_articles")
    // The old validators describe a local batch that has been replaced.
    db.exec("DELETE FROM provider_state")
  })
}

function serverPrefix(selection: string) {
  return selection.slice(0, selection.indexOf("|") + 1)
}

export function backendSnapshot(dir: string, requestedSelection?: string) {
  return withStore(dir, db => {
    const snapshot = readSnapshot(db)
    const state = db.prepare("SELECT selection FROM feed_state").get()!
    // Numeric IDs only mean something on their original server. Keep the
    // article links, queue positions and display history when switching.
    if (requestedSelection !== undefined && serverPrefix(String(state.selection ?? "")) !== serverPrefix(requestedSelection)) {
      db.exec("UPDATE backend_articles SET server_id=NULL WHERE server_id IS NOT NULL")
    }
    const serverIds = new Map<string, number>()
    for (const row of db.prepare("SELECT * FROM backend_articles WHERE position IS NOT NULL AND server_id IS NOT NULL ORDER BY position").all()) {
      serverIds.set(String(row.article_key), Number(row.server_id))
    }
    // A repeated progress report is safe, even after a lost response.
    const displayedIds = db.prepare(`
      SELECT server_id FROM display_history JOIN backend_articles USING(article_key)
      WHERE server_id IS NOT NULL ORDER BY displayed_at DESC LIMIT 200
    `).all().map(row => Number(row.server_id))
    return {
      ...snapshot, serverIds, displayedIds,
      selection: state.selection === null ? null : String(state.selection),
      checkedAt: snapshot.cache.fetchedAt,
    }
  })
}

export function saveBackend(
  dir: string, stories: { serverId: number; item: FeedItem }[], selection: string, checkedAt: number,
  received: { serverId: number; item: FeedItem }[] = [],
): void {
  withStore(dir, db => {
    const firstFetched = new Map<string, number>()
    for (const row of db.prepare("SELECT article_key, first_fetched_at FROM articles").all()) {
      firstFetched.set(String(row.article_key), Number(row.first_fetched_at))
    }
    replaceArticles(db, stories.map(story => story.item), firstFetched, checkedAt)
    db.prepare("UPDATE feed_state SET selection=? WHERE id=1").run(selection)
    const save = db.prepare("INSERT OR REPLACE INTO backend_articles VALUES (?, ?, ?)")
    stories.forEach(({ item, serverId }, index) => save.run(itemKey(item), serverId || null, index))
    // A story may have played in local mode before we knew its server ID.
    // Report it on the next refill even if the article itself was evicted.
    const remember = db.prepare(`
      INSERT INTO backend_articles(article_key, server_id)
      SELECT article_key, ? FROM display_history WHERE article_key=?
      ON CONFLICT(article_key) DO UPDATE SET server_id=excluded.server_id
    `)
    for (const row of received) remember.run(row.serverId, itemKey(row.item))
    db.exec("DELETE FROM rotation_state WHERE current_article_key NOT IN (SELECT article_key FROM articles)")
  })
}

export interface ProviderState {
  lastSuccessAt?: number
  nextFetchAt?: number
  failures: number
  etag?: string
  lastModified?: string
}

export function providerStates(dir: string): Map<string, ProviderState> {
  return withStore(dir, db => {
    const providers = new Map<string, ProviderState>()
    for (const row of db.prepare("SELECT * FROM provider_state").all()) {
      providers.set(String(row.provider_id), {
        lastSuccessAt: row.last_success_at === null ? undefined : Number(row.last_success_at),
        nextFetchAt: row.next_fetch_at === null ? undefined : Number(row.next_fetch_at),
        failures: Number(row.failures),
        etag: row.etag === null ? undefined : String(row.etag),
        lastModified: row.last_modified === null ? undefined : String(row.last_modified),
      })
    }
    return providers
  })
}

// Commit the response validators with the stories they describe. A retry
// or an unchanged response only updates the provider's schedule.
export function saveProvider(
  dir: string, id: string, state: ProviderState,
  feed?: { items: FeedItem[]; firstFetchedAt: ReadonlyMap<string, number>; fetchedAt: number },
): void {
  withStore(dir, db => {
    db.prepare(`
      INSERT OR REPLACE INTO provider_state
        (provider_id, last_success_at, next_fetch_at, failures, etag, last_modified)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, state.lastSuccessAt ?? null, state.nextFetchAt ?? null, state.failures,
      state.etag ?? null, state.lastModified ?? null)
    if (feed) replaceArticles(db, feed.items, feed.firstFetchedAt, feed.fetchedAt)
  })
}

export function fillDescriptions(dir: string, items: FeedItem[]): void {
  withStore(dir, db => {
    const fill = db.prepare("UPDATE articles SET description=? WHERE article_key=? AND description IS NULL")
    for (const item of items) {
      if (item.context) fill.run(item.context, itemKey(item))
    }
  })
}

export function cycleSnapshot(dir: string) {
  return withStore(dir, db => readSnapshot(db, dir))
}

export function commitRefresh(
  dir: string, now: number, status: ChannelStatus[],
  feed?: { cache: CacheFile; firstFetchedAt: ReadonlyMap<string, number> },
): void {
  withStore(dir, db => {
    const report = db.prepare(`
      INSERT INTO provider_state(provider_id,last_success_at,failures) VALUES (?,?,?)
      ON CONFLICT(provider_id) DO UPDATE SET
        last_success_at=coalesce(excluded.last_success_at,last_success_at),
        failures=CASE WHEN excluded.failures=0 THEN 0 ELSE failures+1 END
    `)
    for (const s of status) {
      const failed = s.error !== undefined
      report.run(s.providerId ?? s.name, failed ? null : now, failed ? 1 : 0)
    }
    if (feed) {
      replaceArticles(db, feed.cache.items, feed.firstFetchedAt, feed.cache.fetchedAt)
    }
  })
}

export function publishSnapshots(dir: string, cfg: WaitFeedConfig, extensions?: Record<string, unknown>): void {
  withStore(dir, db => {
    const { cache, extra } = readFeed(db, dir)
    cache.items = cache.items.map(it => preferredSource(it, cfg))
    publish(join(dir, "cache.json"), { ...extra, ...cache, ...extensions })
    publish(join(dir, "reader-state.json"), history(db))
  })
}

// One transaction chooses the next card and records the old one. NULL start
// means paused. Never charge missed timer ticks to cards nobody displayed.
export function rotate(dir: string, cfg: WaitFeedConfig, active: boolean, now: number) {
  return withStore(dir, db => {
    const previous = db.prepare("SELECT * FROM rotation_state").get()
    const paused = { current: null, nextAt: null }
    if (!active) {
      if (previous && previous.started_at !== null) db.exec("UPDATE rotation_state SET started_at=NULL")
      return paused
    }
    const items = readFeed(db).cache.items.map(it => visibleStory(it, cfg)).filter(it => it !== undefined)
    if (!items.length) {
      db.exec("DELETE FROM rotation_state")
      return paused
    }
    const prior = items.find(it => itemKey(it) === previous?.current_article_key)
    const duration = cfg.dwellSeconds * 1000
    const start = previous?.started_at
    if (prior && typeof start === "number" && now < start + duration && start <= now) {
      return { current: prior, nextAt: start + duration }
    }
    const marks = history(db)
    const completed = prior && typeof start === "number" && now >= start + duration
    if (completed && prior) {
      const key = itemKey(prior)
      marks.glanced[key] = now
      mergeHistory(db, { glanced: { [key]: now } })
      publish(join(dir, "reader-state.json"), marks)
    }
    const current = prior && !completed && !marks.glanced[itemKey(prior)]
      ? prior : items.find(item => !marks.glanced[itemKey(item)])
    if (!current) {
      if (previous) db.exec("DELETE FROM rotation_state")
      return paused
    }
    db.prepare("INSERT OR REPLACE INTO rotation_state VALUES (1, ?, ?)").run(itemKey(current), now)
    return { current, nextAt: now + duration }
  })
}
