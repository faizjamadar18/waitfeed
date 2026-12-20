# WaitFeed — Claude Code footer and reader

The ticker appears below the prompt while Claude works. Press `Ctrl+N` in
chat to hide or restore it. Use `/feed` to browse stories.

This directory is a Claude Code **mod**: a plugin whose hooks module draws
in the interface. `npx waitfeed init` stages it into
`~/.claude/waitfeed/claude-mod/` and points `env.CLAUDE_CODE_PLUGIN_DIRS`
in `~/.claude/settings.json` at it — the env-var route the mods docs list
for launches where a `--plugin-dir` flag is impossible (`;`-separated on
Windows). `npx waitfeed remove` takes both back out; foreign plugin dirs
survive.

## What it draws

Claude Code's native `StatusLine` hook draws the ticker below the input
and above the hint line. The terminal allows up to five rows, with less
room on smaller screens. The card shows the source, headline, score and
age when available, description and link. It disappears at idle.
WaitFeed doesn't install a `statusLine` shell command.

The `/feed` reader opens even while Claude works. It focuses the first
upcoming story, or the current story if none are queued. Both views
use the same local feed.

## Show / hide on demand

- `Ctrl+N` runs `/waitfeed` and changes only the current session. Setup
  keeps any existing shortcut you assigned to that key.
- `npx waitfeed hide claude` hides the ticker across Claude Code sessions.
  Run `npx waitfeed show claude` to restore it during work.

## The sticky-cursor pane (how the keys behave)

The pane is a **sticky-cursor list** — the vim/fzf/IRC-log contract: the
cursor never leaves view; the window content slips under it one row, only
when it would cross an edge. Content follows the cursor, never the other
way round. Built on the mods events in the build's type declarations
(`claude-code.d.ts`, the 2.1.277 copy — re-verify on your build with
`/plugin-types` after updates):

- **↑ / ↓** inside the pane **move the cursor** one pressable row, across
  both piles (the row the ring sits on draws inverted). Every step re-
  reveals the ring with `$.ui.scroll({ block: 'nearest' })`, so the window
  slides exactly when the cursor reaches its edge — never earlier.
- **The wheel** inside the pane moves the cursor too — this reader has no
  content scrolling; "moves summed in flight" break to at most one step
  per event burst.
- **Enter** opens the focused row's link; **Esc** closes
  the pane. **Tab** also walks rows, and mouse clicks work in fullscreen
  rendering — all host-native.
- **PageUp / PageDown / Home / End keep scrolling the window** — the one
  documented scroll path left to them; the translator passes them through.
- At either list edge the extra press is a no-op. A refresh that reshapes
  the piles may reseat the cursor to the first drawn row.
- Fail-soft everywhere: a denied ring move or a thrown hook falls back to
  `next(e)` — the host's own scroll — via `.catch` on both gating hooks.

A mod cannot bind Tab or the arrow keys (`interface.md`: "A mod can't bind
Tab or the arrow keys to anything else") — no key is intercepted here;
`ui.scroll` is consumed **per the hook contract** ("a hook kept the
window") and re-expressed as cursor moves.

## Data rules (host parity)

- The mod reports whether Claude is working through the staged Node helper.
  The daemon chooses the current card. While busy, the mod checks back every
  five seconds or at the next card change, whichever comes first.
- The reader separates NOW PLAYING, UPCOMING and SEEN. It reads the shared
  `~/.config/waitfeed/cache.json` for saved stories.
- The mod reads the shared `~/.config/waitfeed/reader-state.json` snapshot.
  A full display marks a story as seen for seven days. For web addresses,
  only the scheme and host ignore case.
- The daemon saves display history in SQLite and refreshes the snapshot.
  Opening a link leaves history alone.

## Version gate

The terminal must support the `StatusLine` render hook. This hook was
verified in Claude Code **2.1.353**. The hooks module
obeys every static-analysis rule: string-literal event names, `$` calls in
full, `$` passed only to top-level functions of the same file, and no
module paths at all — file/env/process/clock access goes through the mods
API because a hooks module has no Node.js APIs of its own.

## Development

- Validate: `claude plugin validate packages/waitfeed/claude-mod`
- Try without staging: `claude --plugin-dir packages/waitfeed/claude-mod`
- After a session opened the pane once, it reopens from 110 columns; before
  that a mod-opened pane wants 144. Opening it from `/feed` always works.
- Tests: `tests/claude-mod.test.ts` (source contract), the `claude` blocks
  in `tests/cli.test.ts` (staging + removal). Run the full suite from the
  repo root: `npx vitest run`.

The mod is strictly observational: it draws, and it never touches prompts,
tools, or agent behavior.
