# WaitFeed

[![npm version](https://img.shields.io/npm/v/waitfeed?style=flat-square&label=npm&color=fcaa2d)](https://www.npmjs.com/package/waitfeed)
[![Total npm downloads](https://img.shields.io/npm/dt/waitfeed?style=flat-square&label=total%20downloads)](https://www.npmjs.com/package/waitfeed)
[![license](https://img.shields.io/npm/l/waitfeed?style=flat-square&label=license)](https://github.com/faizjamadar18/waitfeed/blob/main/LICENSE)
[![node](https://img.shields.io/node/v/waitfeed?style=flat-square&label=node)](https://github.com/faizjamadar18/waitfeed/blob/main/packages/waitfeed/package.json)
[![CI](https://img.shields.io/github/actions/workflow/status/faizjamadar18/waitfeed/ci.yml?label=CI&style=flat-square&branch=main)](https://github.com/faizjamadar18/waitfeed/actions/workflows/ci.yml)

> While your agent works, a slim news ticker appears above the prompt
> (OpenCode) or in the status line (Claude Code, Antigravity, Codex CLI).
> It's gone the moment the agent stops — which is when you start typing.
> In OpenCode and Claude Code, `/feed` opens the fullscreen reader.
> One key hides the card while the agent works (`Ctrl+O` in OpenCode,
> `Ctrl+N` in Claude Code; `npx waitfeed toggle` anywhere).
> **No ads. No accounts. No API keys.**

Every card is real news — a headline, a short blurb from the fetched data,
and the origin link underneath. If a source goes offline, the ticker keeps
playing saved stories it hasn't shown yet.

## Hosts

One package, four terminal AI coding agents:

- **[OpenCode](https://opencode.ai)** — the original home: the ticker lives
  above the prompt, and `/feed` opens the fullscreen reader. Every card is
  the fetched headline, the feed's own description, and the origin link —
  the same keyless card the other hosts show, with nothing invented.
- **[Claude Code](https://claude.com/claude-code)** — the same card in the
  footer below the prompt while Claude works. Use `/feed` to open the
  reader pane. Full behavior in
  [`claude/README.md`](claude/README.md).
- **Google Antigravity (AGY)** — the same card in the agent statusline,
  shown while the agent is working (`working`/`tool_use`/`reviewing`) and
  quiet on the splash screen and idle states.

- **Codex CLI** — a custom footer shows the shared story while Codex works.

All four share one local daemon and one SQLite database in
`~/.config/waitfeed/`. The daemon downloads news and picks one headline for
all working sessions. When the last agent goes idle, playback pauses.
The next task resumes on the saved headline with a fresh timer.

OpenCode, Claude Code and Codex CLI check in every five seconds while working. After
30 seconds of silence the daemon stops counting that client. Antigravity
reports state changes, so it catches up on redraw and can pause after
60 seconds without an update. Older clients without a conversation ID
keep their local rotation. The daemon exits after 45 seconds without
activity once downloads finish.

## Upgrading from JSON

Install Node.js 26 LTS and close older sessions before upgrading. Run
`npx waitfeed init` again to update staged hooks, then restart your tools.
The first refresh or display update imports existing news and display times
into `~/.config/waitfeed/waitfeed.db`. Original files are kept alongside it
as `cache.json.pre-sqlite` and `reader-state.json.pre-sqlite` when present.
WaitFeed saves a backup before upgrading SQLite to schema version 3.
The backup is `waitfeed.db.v1.bak` or `waitfeed.db.v2.bak`, depending on
the previous version. A v1 backup retains old clicks. The upgraded database
only records which stories played. If an older download is still running,
let it finish and retry setup. Update every tool that uses the shared folder,
including any pinned OpenCode plugin, before restarting your sessions.
Keep `config.json` and Antigravity's existing rotation file in place.

After migration, `cache.json` and `reader-state.json` are generated snapshots.
Older plugins that still write these files
can lose changes. To roll back, close all hosts, back up the entire directory,
restore the pre-SQLite copies under their original names and reinstall the
previous version. The copies contain only data from before the upgrade.

## Install

Run the interactive setup wizard — it detects which of the four agents are
installed and wires each one (idempotent — re-running never duplicates):

```bash
npx waitfeed init
```

To configure OpenCode by hand, add `waitfeed` to `plugins` in your
`opencode.json(c)`:

```jsonc
{
  "plugins": ["waitfeed"]
}
```

## Uninstall

```bash
npx waitfeed remove
```

Removes the integration from every agent — the config entries and the
staged bundle files — and then deletes `~/.config/waitfeed/` (the news
cache and your channel choices). Nothing of WaitFeed is left configured
anywhere; `npx waitfeed init` afterwards starts the onboarding fresh.

- Keep the data folder but remove the integrations:
  `npx waitfeed remove --keep-data`.
- Plain `npm uninstall waitfeed` only removes the npm package — it never
  touches the agent integrations, which is exactly what `remove` is for.
  If you installed the package globally, finish with
  `npm uninstall -g waitfeed`.

## Use

**OpenCode**

- **During a run**, the ticker rotates story cards while the agent works.
- **`/feed`** opens the reader. Choose **Sources** to toggle Hacker News,
  DEV.to, GitHub or Reddit r/programming. Press **Enter** on a story to open
  its link or **Esc** to close the reader.
- **`Ctrl+O`** shows or hides the card while the agent works: press it to
  dismiss the ticker while you focus on code, press it again to bring it back.
  It is inert at idle (nothing renders then). While hidden mid-run, a one-line
  hint keeps the key discoverable. A dismissal lasts the current turn; the
  next turn brings the card back.
- Channel switches save instantly to `~/.config/waitfeed/config.json`; a
  disabled channel is not even contacted by the next fetch cycle.

**Claude Code** (full behavior in [`claude/README.md`](claude/README.md))

- The ticker appears below the prompt while Claude works. Claude allows up
  to five rows, depending on available space.
- **`Ctrl+N`** runs `/waitfeed` in chat to hide or restore the ticker.
- **`npx waitfeed hide`** dismisses the card mid-run; **`npx waitfeed show`**
  resumes it. Nothing ever renders at idle.
- **`/feed`** opens the reader pane: arrows move, **Enter** opens the link, **Esc** closes.
- Channels are shared with OpenCode; without it, toggle them by editing
  `~/.config/waitfeed/config.json`.

**Codex CLI**

Select Codex CLI during setup and restart Codex. The wizard registers a
local [status line provider](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/skills/src/assets/samples/create-statusline/SKILL.md)
under `CODEX_HOME` (normally `~/.codex`). If Custom status line is explicitly
disabled, enable it in `/experimental` and restart. An existing provider
selection stays in place until you choose WaitFeed in `/statusline`.
The custom footer supports a subset of built-in fields. Use
`npx waitfeed toggle codex` to hide or show headlines for Codex alone.

**Antigravity (AGY)**

- Start `agy` — the statusline ticker rotates while the agent works, and
  renders nothing at idle (the terminal is your own).
- **`npx waitfeed hide`** / **`npx waitfeed show`** / **`npx waitfeed toggle`**
  switch the card from any shell — AGY exposes no keybinding API, so the
  shared CLI is the switch. The card is always quiet at idle.
- Channels are shared with OpenCode, exactly as above.

**Article links and reader history**

Article links are deduplicated across sources. For HTTP(S) links, scheme and
host case are ignored; path, query and fragment case are preserved, so distinct
articles keep separate display times in both readers. Links are opened as
supplied by the feed. Fallback IDs keep their case, too.

Older versions lowercased entire links in saved marks. Their original case
cannot be recovered, so a previously seen article with an uppercase path or
query may appear as new after upgrading. Existing marks retain their usual
36-hour expiry; no case-insensitive lookup is used to guess which article they
belonged to.

## Configuration

`~/.config/waitfeed/config.json` (shared by every host):

| Key | Default | Meaning |
| --- | --- | --- |
| `backend` | `true` on new setups | Use the hosted feed. Set to `false` for direct feeds. |
| `sources` | varies by mode | `hn`, `devto`, `github`, `reddit` (direct), `techcrunch` and `theverge` (hosted) |
| `dwellSeconds` | `12` | card hold time during a run (5–120s) |
| `newsMode` | `"auto"` | `"auto"` shows the card only while the agent works, `"hide"` forces it off mid-run; nothing renders at idle (`"show"` is a legacy alias of `"auto"`) |
| `newsModes` | — | optional per-host overrides (`opencode`/`claude`/`agy`/`codex`) set by `npx waitfeed hide <host>` |
| `setupDone` | `false` | set by your first keypress inside the reader |

New installs use the hosted feed. The daemon sends a random device ID,
enabled sources and story IDs (displayed, playing and queued) to
`https://waitfeed-backend.onrender.com`. The service uses these to avoid
repeats. Feed requests exclude your prompts, project paths and code.
Settings and playback history stay in SQLite on your computer.

Run `npx waitfeed init --local` to fetch directly from Hacker News, DEV,
GitHub and Reddit instead. Existing local installs keep their mode on
upgrade. Use `npx waitfeed init --hosted` to switch to the hosted feed.
Hosted mode offers Hacker News, DEV and GitHub plus optional TechCrunch and
The Verge. The server ranks stories and sends up to 20 at a time. The
daemon requests more when fewer than three are waiting. Saved stories can
play while the server wakes up. A first request can take about a minute.

## Honest limits

- Items whose fetched description is too thin are dropped rather than padded
  out with filler.
- SQLite remembers completed displays by link for seven days. If nothing
  unseen is available, the ticker waits. Different links to the same story
  can still appear.
- Every host renders the same keyless card — headline, the feed's own
  description, and the origin link. There is no LLM in the loop, so the
  project stays free of API keys by design.
- First run: the ticker stays honestly empty for a few seconds until the
  first fetch lands. A sleeping server can take longer.

## Requirements

- One or more of: **OpenCode** (v2 plugin API — npm plugin packages load via
  `plugins` in `opencode.json(c)`), **Claude Code** (mods + hooks, verified on v2.1.353),
  **Google Antigravity** (`agy` statusline), or **Codex CLI** with custom status lines.
- Node.js 26 LTS or later (npm may warn about `@opentui/core` engine ranges — that is
  OpenCode's own TUI dependency and runs inside OpenCode's runtime;
  installation via `npm install` is not the intended use)

## Dependency notes

WaitFeed pins its direct runtime dependencies to exact versions. The
OpenCode SDK supplies TypeScript definitions during development. The
published adapters use the plugin objects directly, so installing WaitFeed
doesn't require downloading the SDK's development tools.

## Contributing & security

The project lives at
[github.com/faizjamadar18/waitfeed](https://github.com/faizjamadar18/waitfeed) —
see the [contributing guide](https://github.com/faizjamadar18/waitfeed/blob/main/.github/CONTRIBUTING.md),
[changelog](https://github.com/faizjamadar18/waitfeed/blob/main/docs/CHANGELOG.md),
and [security policy](https://github.com/faizjamadar18/waitfeed/blob/main/.github/SECURITY.md).
Report vulnerabilities privately, never in a public issue.

## License

MIT.
