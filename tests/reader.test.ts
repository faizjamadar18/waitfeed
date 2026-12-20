// /feed groups stories by completed displays. Opening a link does not move it.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  emptyReaderState,
  fallbackStory,
  groupItems,
  itemKey,
  loadReaderState,
  markItem,
  pruneState,
  saveReaderState,
  visibleStory,
} from "../packages/waitfeed/opencode/reader-state"
import { DEFAULT_CONFIG } from "../packages/waitfeed/core/config"
import type { FeedItem } from "../packages/waitfeed/core/types"

/** A fixed "now" every test shares, so marks and pruning are exact. */
const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOUR = 3_600_000

const item = (url: string, time?: number): FeedItem => ({
  id: `hn-${url}`,
  source: "HN",
  title: "two trains collide near toledo spain",
  url,
  time,
})

let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "waitfeed-reader-"))
})

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

describe("reader-state marks", () => {
  it("shows a shared link from a selected backend publisher only in backend mode", () => {
    const story = item("https://example.com/shared")
    story.sources = [
      { providerId: "HN", id: story.id, source: "HN" },
      { providerId: "The Verge", id: "v1", source: "The Verge" },
    ]
    const cfg = { ...DEFAULT_CONFIG, sources: { ...DEFAULT_CONFIG.sources, hn: false, theverge: true } }
    expect(visibleStory(story, cfg)).toBeUndefined()
    expect(visibleStory(story, { ...cfg, backend: true })?.source).toBe("The Verge")
  })

  it("ignores retired sources in old snapshots and keeps their enabled public copies", () => {
    const old = { ...item("https://example.com/old"), source: "RSS" }
    expect(visibleStory(old, DEFAULT_CONFIG)).toBeUndefined()
    const shared = { ...old, sources: [
      { providerId: "RSS:old", source: "RSS", id: "old" },
      { providerId: "R/PROG", source: "R/PROG", id: "public" },
    ] }
    expect(visibleStory(shared, DEFAULT_CONFIG)?.source).toBe("R/PROG")
    expect(visibleStory(shared, { ...DEFAULT_CONFIG, sources: { ...DEFAULT_CONFIG.sources, reddit: false } })).toBeUndefined()
  })

  it("keeps a pinned story through a refresh but respects live source switches", () => {
    const pinned = item("https://example.com/15")
    pinned.sources = [
      { providerId: "HN", id: pinned.id, source: "HN" },
      { providerId: "DEV", id: "dev-5", source: "DEV" },
    ]
    const config = { ...DEFAULT_CONFIG, sources: { ...DEFAULT_CONFIG.sources, hn: false } }
    expect(visibleStory(pinned, config)).toMatchObject({ url: pinned.url, source: "DEV" })
    config.sources.devto = false
    expect(visibleStory(pinned, config)).toBeUndefined()
  })

  it("itemKey normalizes the scheme and host, preserves the suffix and falls back to the id", () => {
    expect(itemKey(item("  HTTPS://Example.com/A?id=AbC#Section  "))).toBe("https://example.com/A?id=AbC#Section")
    expect(itemKey(item("https://User:Pass@EXAMPLE.com/A"))).toBe("https://User:Pass@example.com/A")
    expect(itemKey(item("https://[ABCD::1]:8080/A"))).toBe("https://[abcd::1]:8080/A")
    expect(itemKey(item("not-a-URL"))).toBe("not-a-URL")
    const noUrl: FeedItem = { id: "hn-1", source: "HN", title: "no link here", url: "" }
    expect(itemKey(noUrl)).toBe("hn-1")
    expect(itemKey({ ...noUrl, id: "HN-AbC" })).toBe("HN-AbC")
  })

  it("markItem records without mutating the input state", () => {
    const state = emptyReaderState()
    const next = markItem(state, "glanced", "k1", NOW)
    expect(next.glanced.k1).toBe(NOW)
    expect(state.glanced.k1).toBeUndefined() // the caller's state is untouched
  })

  it("markItem overwrites an existing mark with the later timestamp", () => {
    let state = markItem(emptyReaderState(), "glanced", "k1", NOW - MINUTE)
    state = markItem(state, "glanced", "k1", NOW)
    expect(state.glanced.k1).toBe(NOW)
  })
})

describe("reader grouping — seen vs upcoming", () => {
  it("keeps backend order during a daemon restart while skipping completed, expired and disabled cards", () => {
    const cfg = { ...DEFAULT_CONFIG, backend: true, sources: { ...DEFAULT_CONFIG.sources, devto: false } }
    const now = Date.now()
    const completed = item("https://example.org/1", now)
    const state = markItem(emptyReaderState(), "glanced", itemKey(completed), now)
    const hidden = { ...item("https://example.org/2", now), source: "DEV" }
    const expired = item("https://example.org/3", now - 73 * HOUR)
    const waiting = item("https://example.org/4", now - HOUR)
    const saved = [completed, hidden, expired]
    expect(fallbackStory(saved, state, cfg)).toBeUndefined()
    expect(fallbackStory([...saved, waiting, item("https://example.org/5", now)], state, cfg)).toEqual(waiting)
  })

  it("shares a display mark across HTTP scheme and host case variations", () => {
    const first = item("HTTPS://EXAMPLE.com/Article")
    const duplicate = item("https://example.com/Article")
    const state = markItem(emptyReaderState(), "glanced", itemKey(first), NOW)
    expect(groupItems([duplicate], state).seen).toEqual([duplicate])
  })

  it("does not guess that a legacy lowercase mark belongs to an uppercase path", () => {
    const upper = item("https://example.com/Article")
    const lower = item("https://example.com/article")
    const legacy = { glanced: { "https://example.com/article": NOW } }
    const groups = groupItems([upper, lower], legacy)
    expect(groups.seen).toEqual([lower])
    expect(groups.upcoming).toEqual([upper])
  })

  it("a display mark does not hide a different case-sensitive article", () => {
    const first = item("https://example.com/Article?id=AbC")
    const second = item("https://example.com/article?id=abc")
    const state = markItem(emptyReaderState(), "glanced", itemKey(first), NOW)
    const groups = groupItems([first, second], state)
    expect(groups.seen).toEqual([first])
    expect(groups.upcoming).toEqual([second])
  })

  it("unseen items stay in upcoming, in input order (newest first)", () => {
    const items = [item("a", NOW), item("b", NOW - MINUTE), item("c", NOW - 2 * MINUTE)]
    const { seen, upcoming } = groupItems(items, emptyReaderState())
    expect(seen).toEqual([])
    expect(upcoming.map((i) => i.url)).toEqual(["a", "b", "c"])
  })

  it("only displayed articles are seen, most recent display first", () => {
    const items = [item("a"), item("b"), item("c")]
    let state = markItem(emptyReaderState(), "glanced", "b", NOW - HOUR)
    state = markItem(state, "glanced", "c", NOW - 2 * HOUR)
    const { seen, upcoming } = groupItems(items, state)
    expect(seen.map((i) => i.url)).toEqual(["b", "c"]) // latest mark first
    expect(upcoming.map((i) => i.url)).toEqual(["a"])
  })

  it("ignores legacy link opens when grouping stories", async () => {
    const path = join(dir, "legacy.json")
    await writeFile(path, JSON.stringify({ read: { a: Date.now() }, glanced: {} }))
    const story = item("a")
    expect(groupItems([story], await loadReaderState(path))).toEqual({ seen: [], upcoming: [story] })
  })
})

describe("reader-state pruning", () => {
  it("drops marks past the retention window and keeps fresh ones", () => {
    let state = markItem(emptyReaderState(), "glanced", "fresh", NOW - MINUTE)
    state = markItem(state, "glanced", "last-week", NOW - 7 * 24 * HOUR)
    state = markItem(state, "glanced", "previous", NOW - 6 * 24 * HOUR)
    const pruned = pruneState(state, NOW)
    expect(pruned.glanced.fresh).toBe(NOW - MINUTE)
    expect(pruned.glanced["last-week"]).toBeUndefined()
    expect(pruned.glanced.previous).toBe(NOW - 6 * 24 * HOUR)
  })
})

describe("reader-state persistence", () => {
  it("saves atomically, loads back, and leaves no tmp litter", async () => {
    const path = join(dir, "reader-state.json")
    const state = markItem(emptyReaderState(), "glanced", "k1", Date.now())
    await saveReaderState(path, state)
    await expect(loadReaderState(path)).resolves.toEqual(state)
    const leftovers = (await readdir(dir)).filter((f) => f.includes(".tmp"))
    expect(leftovers).toEqual([])
  })

  it("a missing file reads as an empty ledger", async () => {
    await expect(loadReaderState(join(dir, "nope.json"))).resolves.toEqual(emptyReaderState())
  })

  it("a corrupt file reads as an empty ledger instead of crashing", async () => {
    const path = join(dir, "broken.json")
    await writeFile(path, "{ this is not json", "utf8")
    await expect(loadReaderState(path)).resolves.toEqual(emptyReaderState())
  })
})

describe("the OpenCode reader wires the ledger to the native popup (source contract)", () => {
  const tui = async (): Promise<string> =>
    readFile(join(import.meta.dirname, "..", "packages", "waitfeed", "opencode", "tui.tsx"), "utf8")

  it("/feed opens the native OpenCode popup (never a custom panel)", async () => {
    const src = await tui()
    expect(src).toContain("context.ui.dialog.select<string>({")
    expect(src).not.toContain("context.ui.panel.open(")
    expect(src).not.toContain("NewsPanel")
    expect(src).not.toContain("session.panel")
  })

  it("the [Sources] row opens the toggle menu; toggling works by selection only, no key pressing", async () => {
    const src = await tui()
    expect(src).toContain("__toggle_feeds__")
    expect(src).toContain("openFeedToggleMenu(")
    expect(src).toContain("← Back to News Reader")
    for (const forbidden of ["keymap.mode.push", 'bind: "x"', 'bind: "1"', 'bind: "f"', "keyInput"]) {
      expect(src, `reader must not touch keys: ${forbidden}`).not.toContain(forbidden)
    }
  })

  it("sections are native category headers — the host draws them with a gap above", async () => {
    const src = await tui()
    expect(src).toContain("category: seenCategory")
    expect(src).toContain("category: upcomingCategory")
    expect(src).toContain("SEEN — already brought to you (")
    expect(src).toContain("UPCOMING — new to you (")
    for (const fake of ["__gap__", "__seen__", "__upcoming__"]) {
      expect(src, `fake section rows must be gone: ${fake}`).not.toContain(fake)
    }
  })

  it("descriptions stay body-only; the width comes from the dialog's own presentation knob", async () => {
    const src = await tui()
    expect(src).not.toContain("`> ${it.url}`") // the link opens on Enter — never glued into the row text
    expect(src).toContain("Type to search headlines or sources (hn, gh, dev, reddit)...")
    // size lives on the ACTIVE dialog, never inside select() args (the host
    // ignores hints there), and never applied late — late re-measures clip.
    expect(src).toContain(`context.ui.dialog.set({ size: "xlarge" })`)
    expect(src, "select() args never take size — no spread hint").not.toContain("...({ size:")
    expect(src).not.toContain("}, 10)")
    expect(src).not.toContain("}, 50)")
  })

  it("follows the shared clock and leaves marking displays to the daemon", async () => {
    const src = await tui()
    expect(src).toContain("requestFeed(")
    expect(src).toContain("nextAt")
    expect(src).toContain("NOW PLAYING")
    expect(src).not.toContain("markGlanced(")
    expect(src).not.toContain("rotationTick")
    expect(src).toContain("prompt.footer.status")
    expect(src).not.toContain("✓ done")
  })

  it("news rows never print the auto bookkeeping label (glanced) — it ate headline width", async () => {
    const src = await tui()
    expect(src).not.toContain("`glanced ${formatAgo(glanceAt)}`")
    expect(src, "glanceAt stays ledger-only — not a row label").not.toContain("const glanceAt")
    expect(src).toContain("openUrl(chosen)")
    expect(src).not.toContain("markRead(")
    expect(src).toContain("const footer = [score, ago]")
  })

  it("uses the Windows URL handler without passing links to a shell and handles launch errors", async () => {
    const src = await tui()
    expect(src).toContain('spawn("rundll32", ["url.dll,FileProtocolHandler", url]')
    expect(src).not.toContain('spawn("cmd"')
    expect(src).toContain('child.once("error"')
  })
})
