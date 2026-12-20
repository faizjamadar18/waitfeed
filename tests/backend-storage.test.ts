import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { expect, it, vi } from "vitest"
import { DEFAULT_CONFIG } from "../packages/waitfeed/core/config"
import { HISTORY_TTL_MS } from "../packages/waitfeed/core/reader-state"
import {
  backendSnapshot, providerStates, publishSnapshots, rotate, saveBackend, saveProvider, useLocalFeed,
} from "../packages/waitfeed/core/storage"

const now = Date.now()
const stories = [1, 2, 3].map(serverId => ({
  serverId,
  item: {
    id: "hn-" + serverId, source: "HN", url: "https://example.org/" + serverId,
    title: "Story " + serverId, time: now - 100 + serverId,
  },
}))

it("backs up v2 and retires its lock only after an older download finishes", () => {
  const dir = mkdtempSync(join(tmpdir(), "waitfeed-upgrade-"))
  try {
    saveBackend(dir, stories, "HN", now)
    rotate(dir, DEFAULT_CONFIG, true, now)
    const path = join(dir, "waitfeed.db")
    const db = new DatabaseSync(path)
    try {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(3)
      db.exec(`
        ALTER TABLE feed_state RENAME TO backend_state;
        CREATE TABLE refresh_state(id INTEGER PRIMARY KEY,owner_token TEXT,expires_at INTEGER,last_success_at INTEGER);
        INSERT INTO refresh_state VALUES(1,'old',${now + 60000},${now});
        PRAGMA user_version=2;
      `)
      expect(() => backendSnapshot(dir)).toThrow(/download/)
      db.exec("UPDATE refresh_state SET owner_token=NULL, expires_at=NULL")
      const saved = backendSnapshot(dir)
      expect(saved.selection).toBe("HN")
      expect(saved.cache.fetchedAt).toBe(now)
      expect(saved.cache.items.map(item => item.id)).toEqual(["hn-1", "hn-2", "hn-3"])
      expect(saved.protectedKeys.has(stories[0].item.url)).toBe(true)
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='refresh_state'").get()).toBeUndefined()
      const backup = new DatabaseSync(path + ".v2.bak", { readOnly: true })
      try {
        expect(backup.prepare("SELECT last_success_at FROM refresh_state").get()?.last_success_at).toBe(now)
      } finally { backup.close() }
    } finally { db.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it("keeps server order after reopening SQLite and remembers evicted stories for seven days", () => {
  const dir = mkdtempSync(join(tmpdir(), "waitfeed-order-"))
  try {
    saveBackend(dir, stories.slice(0, 2), "HN", now)
    const first = rotate(dir, DEFAULT_CONFIG, true, now)
    expect(first.current?.id).toBe("hn-1")
    saveBackend(dir, stories, "HN", now + 10)
    expect(rotate(dir, DEFAULT_CONFIG, true, now + 10)).toEqual(first)
    publishSnapshots(dir, DEFAULT_CONFIG)
    const cache = JSON.parse(readFileSync(join(dir, "cache.json"), "utf8"))
    expect(cache.items.map((it: { id: string }) => it.id)).toEqual(["hn-1", "hn-2", "hn-3"])
    expect(rotate(dir, DEFAULT_CONFIG, true, first.nextAt!).current?.id).toBe("hn-2")
    saveBackend(dir, stories.slice(1), "HN", now + 30_000)
    const saved = backendSnapshot(dir)
    expect(saved.selection).toBe("HN")
    expect(saved.checkedAt).toBe(now + 30_000)
    expect(saved.displayedIds).toEqual([1])
    expect(saved.serverIds.get(stories[1].item.url)).toBe(2)
    expect(saved.protectedKeys.has(stories[1].item.url)).toBe(true)
    vi.spyOn(Date, "now").mockReturnValue(first.nextAt! + HISTORY_TTL_MS)
    expect(backendSnapshot(dir).displayedIds).toEqual([])
  } finally {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("switches to local date order and makes local providers due only once", () => {
  const dir = mkdtempSync(join(tmpdir(), "waitfeed-local-"))
  try {
    const scheduled = { failures: 0, nextFetchAt: now + 60_000, etag: "old" }
    saveProvider(dir, "HN", scheduled)
    saveBackend(dir, stories, "HN", now)
    useLocalFeed(dir)
    expect(backendSnapshot(dir).selection).toBeNull()
    expect(backendSnapshot(dir).cache.items.map(it => it.id)).toEqual(["hn-3", "hn-2", "hn-1"])
    expect(providerStates(dir).get("HN")?.nextFetchAt ?? 0).toBeLessThanOrEqual(now)
    saveProvider(dir, "HN", scheduled)
    useLocalFeed(dir)
    expect(providerStates(dir).get("HN")).toMatchObject(scheduled)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
