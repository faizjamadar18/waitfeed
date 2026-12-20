// WaitFeed statusline runner for the Antigravity CLI (agy).
//
// The AGY TUI executes this script whenever the agent state changes, piping
// the documented state JSON to stdin and rendering our stdout. Behavior
// (all decisions in core/agy.ts):
//   - an ACTIVE session (working/tool_use/reviewing) → the dwell-correct
//     card, colored like the OpenCode news panel (tui.tsx palette):
//       ▍ [HN] title · ▲ 17 · 12h        ← channel-colored badge, muted meta
//       Ships hoard oil at sea…          ← muted fed description, ≤3 rows
//       github.com/…/the-story           ← muted OSC 8 link: ctrl+click opens it
//   - idle, sign-in/startup, error, unknown/missing → prints nothing (the
//     dwell clock stands still; the news never shows on the splash screen)
//   - each conversation catches up to the shared card on redraw.
//     Older hosts without IDs use agy-rotation.json in local mode only.
//
// Glue only: parse stdin → load shared data → render → print (painting
// included, as paintAgyRows lives in core). Plain-Node compatible because
// AGY has no TypeScript loader; `npm run build:agy` bundles this file (with
// core) into agy/dist/statusline.mjs.
//
// Every file access anchors to the user's home directory; the --data-dir
// flag exists purely for tests and manual debugging.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { getHostNewsMode, loadConfig, newsVisible } from "../../core/config"
import { requestFeed } from "../../core/daemon-client"
import { readCacheDoc } from "../../core/pipeline"
import { itemKey } from "../../core/item-key"
import { loadReaderState } from "../../core/reader-state"
import { recordMarks } from "../../core/storage"
import type { FeedItem } from "../../core/types"
import {
  isAgyBusy,
  pickAgyCard,
  paintAgyRows,
  renderAgySnapshot,
  AGY_DWELL_DEFAULT_MS,
  type AgyStatuslineState,
} from "../../core/agy"

function dataDir(argv: string[]): string {
  const i = argv.indexOf("--data-dir")
  const custom = i >= 0 ? argv[i + 1] : undefined
  return custom && custom.length > 0 ? custom : join(homedir(), ".config", "waitfeed")
}

/** Collect everything the parent pipes to stdin; tolerate a silent host by
 * finishing exactly once on end/close/error, and skip a TTY (manual test run
 * = "no payload" preview mode). */
function readStdinText(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve("")
      return
    }
    let buffer = ""
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(guard)
      resolve(buffer)
    }
    const guard = setTimeout(finish, 2_000)
    if (typeof guard.unref === "function") guard.unref()
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk: string) => {
      buffer += chunk
    })
    process.stdin.once("end", finish)
    process.stdin.once("close", finish)
    process.stdin.once("error", finish)
  })
}

function parseState(raw: string): AgyStatuslineState & { id?: string } {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed && typeof parsed === "object") {
      const agentState =
        typeof parsed.agent_state === "string"
          ? parsed.agent_state
          : typeof parsed.agentState === "string"
            ? parsed.agentState
            : undefined
      const terminalWidth =
        typeof parsed.terminal_width === "number"
          ? parsed.terminal_width
          : typeof parsed.terminalWidth === "number"
            ? parsed.terminalWidth
            : undefined
      return {
        id: [parsed.conversation_id, parsed.session_id].find(
          (value): value is string => typeof value === "string" && value.trim() !== "",
        ),
        agent_state: agentState,
        terminal_width: terminalWidth,
      }
    }
  } catch {
    // a non-JSON payload (or no payload at all) = quiet: the splash shows nothing
  }
  return {}
}

/** The persisted dwell walk: how many full dwell windows the walk has
 * completed while busy, and when the current window opened. Legacy files
 * ({rotation}) migrate: a render-count walk becomes a tick count. Any
 * failure here is non-fatal — the ticker still renders. */
interface DwellState { ticks: number; windowStart: number; card?: FeedItem }

async function readDwellState(file: string): Promise<DwellState> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<DwellState> & { rotation?: unknown }
    const ticksRaw = typeof parsed.ticks === "number" && parsed.ticks >= 0 ? parsed.ticks : undefined
    const legacy = typeof parsed.rotation === "number" && parsed.rotation >= 0 ? parsed.rotation : undefined
    const ticks = ticksRaw ?? legacy ?? 0
    const windowStart = typeof parsed.windowStart === "number" && parsed.windowStart > 0 ? parsed.windowStart : 0
    return { ticks, windowStart, card: parsed.card }
  } catch {
    return { ticks: 0, windowStart: 0 }
  }
}

async function writeDwellState(file: string, state: DwellState): Promise<void> {
  try {
    await mkdir(join(file, ".."), { recursive: true })
    const tmp = `${file}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(state), "utf8")
    await rename(tmp, file)
  } catch {
    // never fail the statusline render over bookkeeping
  }
}

export async function main(argv: string[]): Promise<void> {
  const dir = dataDir(argv)
  const state = parseState(await readStdinText())
  // The user's config lives next to the cache: same channel switches and
  // dwell seconds the OpenCode TUI honors — tests point --data-dir at a
  // temp dir, so the render stays deterministic there.
  let cfg = null
  try {
    cfg = await loadConfig(dir)
  } catch {
    cfg = null
  }

  // A legacy payload without an ID must still wake the backend daemon.
  // Its redraws share a single lease, separate from identified conversations.
  if (cfg?.backend && !state.id) state.id = "legacy-agy"
  // The CLI calls this program on state changes. A slow redraw joins the
  // current card immediately, without replaying any missed intervals.
  const visible = newsVisible(getHostNewsMode(cfg, "agy"), isAgyBusy(state))
  const shared = state.id
    ? await requestFeed(dir, { host: "agy", id: state.id, state: visible ? "working" : "idle" }).catch(() => null)
    : null
  if (state.id && (!visible || (shared && !shared.current))) return
  const dwellFile = join(dir, "agy-rotation.json")
  const dwell: DwellState = state.id ? { ticks: 0, windowStart: 0 } : await readDwellState(dwellFile)
  const cache = shared?.current
    ? { items: [shared.current], summaries: {}, llmUnavailable: true, fetchedAt: 0 }
    : (await readCacheDoc(join(dir, "cache.json")).catch(() => null))?.cache ?? null
  // A slow daemon startup must not resume an older, anonymous session's clock.
  if (state.id && !shared && cache) {
    const history = await loadReaderState(join(dir, "reader-state.json"))
    cache.items = cache.items.filter(item => !history.glanced[itemKey(item)])
  }
  const now = Date.now()
  const dwellMs = cfg?.dwellSeconds ? cfg.dwellSeconds * 1000 : AGY_DWELL_DEFAULT_MS
  // Preserve this card through a feed replacement, respecting source toggles.
  const pinned = dwell.card?.title ? pickAgyCard([dwell.card], 0, cfg) : undefined
  if (cache && pinned && now - dwell.windowStart < dwellMs) cache.items = [pinned]
  const out = renderAgySnapshot({
    cache,
    config: cfg,
    ticks: dwell.ticks,
    windowStart: dwell.windowStart,
    dwellMs,
    now,
    state,
    host: "agy",
  })
  const card = out.rows.length ? pickAgyCard(cache?.items ?? [], out.ticks, cfg) : undefined
  if (!state.id && (out.windowStart !== dwell.windowStart || card?.id !== dwell.card?.id)) {
    await writeDwellState(dwellFile, { ticks: out.ticks, windowStart: out.windowStart, card })
    // A late redraw can jump several ticks. Only the previous card was
    // actually shown. Clear it on idle so that idle time cannot mark it.
    if (pinned?.url && dwell.windowStart > 0 && now - dwell.windowStart >= dwellMs) {
      const at = dwell.windowStart + dwellMs
      await recordMarks(dir, { glanced: { [itemKey(pinned)]: at } }, 0).catch(() => {
        // A busy database should never hold up or blank the statusline.
      })
    }
  }
  // The card, painted (channel-colored badge, muted body, OSC 8 link — see
  // core). One trailing newline keeps the "print nothing while quiet" shape
  // the host expects.
  const painted = paintAgyRows(out.rows)
  if (painted.length > 0) {
    process.stdout.write(`${painted.join("\n")}\n`)
  } else {
    process.stdout.write("")
  }
}

main(process.argv.slice(2))
  .catch(() => {
    // The statusline render must never blow up the host TUI.
    process.stdout.write("")
  })
  .finally(() => process.exit(0))
