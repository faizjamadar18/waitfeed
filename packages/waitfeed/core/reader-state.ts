// /feed tracks completed ticker displays. Opening a link never changes the queue.
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { FeedItem } from "./types"
import { itemKey } from "./item-key"

export { itemKey } from "./item-key"

/** A displayed link stays known even after its article leaves the cache. */
export const MAX_AGE_MS = 36 * 60 * 60 * 1000
export const HISTORY_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface ReaderState {
  /** url-shaped key -> epoch ms of the mark. */
  glanced: Record<string, number>
}

export const emptyReaderState = (): ReaderState => ({ glanced: {} })

/** Record a mark immutably: returns a NEW state, never mutates the input. */
export function markItem(state: ReaderState, kind: "glanced", key: string, at = Date.now()): ReaderState {
  return { glanced: { ...state[kind], [key]: at } }
}

/** Drop marks outside the display history window. */
export function pruneState(state: ReaderState, now = Date.now()): ReaderState {
  const floor = now - HISTORY_TTL_MS
  const out: ReaderState = { glanced: {} }
  for (const [key, at] of Object.entries(state.glanced)) if (at > floor) out.glanced[key] = at
  return out
}

export interface ReaderGroups {
  /** Displayed at least once, most recent display first. */
  seen: FeedItem[]
  /** Everything still waiting in line, input order preserved (newest first). */
  upcoming: FeedItem[]
}

export function groupItems(items: FeedItem[], state: ReaderState): ReaderGroups {
  const seen: Array<{ it: FeedItem; at: number }> = []
  const upcoming: FeedItem[] = []
  for (const it of items) {
    const at = state.glanced[itemKey(it)]
    if (at > 0) seen.push({ it, at })
    else upcoming.push(it)
  }
  seen.sort((a, b) => b.at - a.at)
  return { seen: seen.map((s) => s.it), upcoming }
}

export function readerStatePath(): string {
  return join(homedir(), ".config", "waitfeed", "reader-state.json")
}

/** Missing or corrupt file → empty ledger. A broken ledger may never break
 * the reader; it degrades to the honest "everything upcoming" view. */
export async function loadReaderState(path: string): Promise<ReaderState> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as Partial<ReaderState>
    return pruneState({
      glanced: raw.glanced && typeof raw.glanced === "object" ? raw.glanced : {},
    })
  } catch {
    return emptyReaderState()
  }
}

/** Save changes through SQLite. Render-only hosts only need the snapshot. */
export async function saveReaderState(path: string, state: ReaderState): Promise<void> {
  const { recordMarks } = await import("./storage")
  await recordMarks(dirname(path), state)
}
