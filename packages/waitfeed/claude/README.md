# WaitFeed — Claude Code Adapter

The [Claude Code mod](../claude-mod/README.md) shows news below the prompt
while Claude works. This directory contains the helper that connects the mod
to the shared daemon.

## What runs here

The SessionStart hook runs the staged scheduler with --cycle to ask the
local daemon for a refresh. The mod sends activity through --session and
receives the shared headline. The daemon records each completed story once.
Opening a link in /feed leaves playback and history alone.

- Keyless by design: the pipeline renders the headline, the feed's own
  description, and the origin link — there is no LLM call anywhere, and the
  project bans API keys.
- The `SessionStart` hook prints nothing, always exits `0`, and a
  failed cycle never surfaces as a hook failure.

Claude Code's native `StatusLine` hook supplies `isWorking` and the available
space, up to five rows. The ticker disappears when Claude is idle. WaitFeed
doesn't install a `statusLine` shell command. The hook was verified in Claude
Code 2.1.353.

## Show / hide on demand

- **`Ctrl+N`** in chat runs `/waitfeed` to hide or restore the ticker in this
  session. Setup registers the shortcut in `~/.claude/keybindings.json` if
  the key is free.
- **`/feed`** opens the reader, even during a turn. Press Enter to open a
  headline or Esc to close the reader.
- **`npx waitfeed hide` / `show` / `toggle`** writes the visibility mode from
  any shell, exactly like the other hosts: `hide` keeps the card off even
  mid-run, `auto` is the busy-only rule above. Add a host (`npx waitfeed hide
  claude`) to write only this host's override.

## Install & migration

`npx waitfeed init` stages the self-contained scheduler bundle into
`~/.claude/waitfeed/dist/`, the mod into `~/.claude/waitfeed/claude-mod/`, and
writes the `SessionStart` cycle hook plus the `env.CLAUDE_CODE_PLUGIN_DIRS`
entry into `~/.claude/settings.json` (idempotent — re-running never
duplicates). It also binds `Ctrl+N`.

When upgrading, run `npx waitfeed init` once and restart Claude Code. Setup
removes obsolete WaitFeed commands and hooks while keeping other status
lines and hooks intact. `npx waitfeed remove` recognizes the same legacy entries.

## Development

- Source: `claude/src/scheduler.ts` — the `--cycle` and `--mark-displayed` runner.
  The card and the reader live in
  `claude-mod/hooks/register.js`.
- Build: `npm run build:claude` from the repo root bundles into
  `claude/dist/scheduler.mjs` (self-contained; the staged directory needs no
  node_modules beside it).
- Tests: `tests/claude-bundle.test.ts` (E2E via plain Node),
  `tests/claude-mod.test.ts` (footer and reader),
  `tests/cli.test.ts` (staging, pruning, idempotency).

The adapter never modifies prompts, tools, or agent behavior.
