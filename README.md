# WaitFeed

[![CI](https://img.shields.io/github/actions/workflow/status/faizjamadar18/waitfeed/ci.yml?label=CI&style=flat-square&branch=main)](https://github.com/faizjamadar18/waitfeed/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/waitfeed?style=flat-square&label=npm&color=fcaa2d)](https://www.npmjs.com/package/waitfeed)
[![Total npm downloads](https://img.shields.io/npm/dt/waitfeed?style=flat-square&label=total%20downloads)](https://www.npmjs.com/package/waitfeed)
[![license](https://img.shields.io/npm/l/waitfeed?style=flat-square&label=license)](./LICENSE)
[![node](https://img.shields.io/node/v/waitfeed?style=flat-square&label=node)](./packages/waitfeed/package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](.github/CONTRIBUTING.md)

> While your AI coding agent works, a slim news ticker appears in your
> terminal — above the prompt in **OpenCode** and in the status lines
> of **Claude Code**, **Google Antigravity** and **Codex CLI**.
> It's gone the moment the agent stops — which is when you start typing.
> In OpenCode and Claude Code, `/feed` opens a fullscreen reader.
> One key hides the card while the agent works (`Ctrl+O` in OpenCode,
> `Ctrl+N` in Claude Code; `npx waitfeed toggle` anywhere). **No ads, accounts or API keys.**

## Why

Waiting on a coding agent is dead time you never chose — the terminal sits
there doing nothing while the work happens. WaitFeed makes every agent
wait count: a live news briefing in the exact place you're already
looking, on your terms. Real news while the agent executes, nothing when
it doesn't, and nothing ever leaves your machine.

## Quick start

```bash
npx waitfeed init
```

The wizard detects which of the four agents are installed and wires each
one — staging self-contained bundles and writing each host's config
(idempotent; re-running never duplicates). Prefer by hand?

- **OpenCode** — add `waitfeed` to `plugins` in your `opencode.json(c)`:
  ```jsonc
  { "plugins": ["waitfeed"] }
  ```
- **Claude Code** — the wizard stages the mod (the news card
  below the prompt, plus the `/feed` reader) and the data-cycle hook, and
  binds `Ctrl+N` to hide the card (details:
  [`packages/waitfeed/claude/README.md`](packages/waitfeed/claude/README.md))
- **Antigravity** — the wizard stages the statusline bundles and plugin
  config for `agy`
- **Codex CLI** — select Codex CLI in the wizard and restart Codex.
  If you already use a custom footer, choose WaitFeed in `/statusline`.

## Uninstall

```bash
npx waitfeed remove
```

Removes the integration from every agent — the config entries and the
staged files — and then deletes `~/.config/waitfeed/` (the news cache and
your channel choices). Nothing of WaitFeed is left configured anywhere;
`npx waitfeed init` afterwards starts the onboarding fresh. `--keep-data`
keeps that folder instead. Plain `npm uninstall waitfeed` only removes the
npm package and never touches the agent integrations — that is what
`remove` is for. If you installed the package globally, finish with
`npm uninstall -g waitfeed`.

## What it does

| Host | Where the card lives | The card | Reader |
| --- | --- | --- | --- |
| OpenCode | above the prompt | headline + the feed's own description + origin link | `/feed` reader — select Sources to toggle channels or a story to open its link |
| Claude Code | footer below the prompt | headline + feed description + origin link | `/feed` pane — arrows move, Enter opens the link; channel toggles via `config.json` |
| Antigravity (AGY) | agent statusline | headline + feed description + origin link | channel toggles via `config.json` |
| Codex CLI | custom status line | headline + description + score + link | `npx waitfeed toggle codex` |

- **Show or hide it on demand.** While the agent works, one action flips the
  card: **`Ctrl+O`** in OpenCode, **`Ctrl+N`** in Claude Code, and
  **`npx waitfeed hide` / `show` / `toggle`** from any shell. Dismiss the
  ticker to focus on code — even mid-run — and bring it back. Nothing
  renders at idle on any host, so the terminal is your own between turns.
- **One data directory for every agent.** Node.js 26 LTS provides SQLite.
  WaitFeed stores news and display history in `~/.config/waitfeed/waitfeed.db`.
  All four hosts share the same local news sequence.
- **Busy means news, idle means nothing.** The card shows only while the
  agent executes — instant on Enter, gone on turn end, Esc, or a
  wait-on-the-user. Two Claude windows never wake each other up.
- **Keyless by design.** Choose Hacker News, DEV.to, GitHub and optional publisher feeds
  during setup. All four tools show a headline, a description
  when available and a link to the original story. No API key or LLM required.

Configuration is deliberately small — one file, `~/.config/waitfeed/config.json`:

| Key | Default | Meaning |
| --- | --- | --- |
| `backend` | `true` on new setups | Use the hosted feed. Set to `false` for direct feeds. |
| `sources` | varies by mode | `hn`, `devto`, `github`, `reddit` (direct), `techcrunch` and `theverge` (hosted) |
| `dwellSeconds` | `12` | card hold time during a run (5–120s) |
| `newsMode` | `"auto"` | `"auto"` follows the agent, `"hide"` forces the card off even mid-run; `"show"` is a legacy alias of `"auto"`. Nothing renders at idle |
| `newsModes` | — | optional per-host overrides (`opencode`/`claude`/`agy`/`codex`), written by `npx waitfeed hide <host>` |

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

SQLite remembers completed displays for seven days. If every available
story has played, the ticker waits for new material.

The full manual (per-host behavior, dependency notes) ships with the
package: [`packages/waitfeed/README.md`](packages/waitfeed/README.md), also
shown on [npm](https://www.npmjs.com/package/waitfeed).

## How it works

One local background process shares downloads and the current headline across
working sessions. The timer pauses when all agents go idle. Antigravity joins
the current headline when its statusline redraws.

```
 Hosted feed or direct news sources
     │  local daemon
     ▼
 ~/.config/waitfeed/waitfeed.db
     │  publish cache.json and reader-state.json for display
     │
     ├─ opencode/   OpenTUI Solid slot renders the cards; /feed reader
     ├─ claude/ · claude-mod/
     │              the mod draws the card in the footer below the prompt
     │              (only while Claude works — the host's own isWorking) and
     │              the /feed reader pane; claude/ contacts the daemon
     ├─ agy/        statusline renders the card from the agent_state JSON
     └─ codex/      local MCP provider serves the current story to Codex CLI
```

Design decisions worth reading the code for:

- **Adapters are thin runners; decisions live in `core/`** — feed selection,
  junk filtering, dwell rotation, and card layout are host-agnostic modules
  with their own suites, so a new host adapter is glue only.
- **Every entry point is observational and fail-open** — hooks print
  nothing, exit 0, and never block; renders never crash the host terminal;
  a missing ledger falls back to legacy behavior rather than blank news.
- **Consumer-machine safety is test-enforced** — the "works in dev, breaks
  on install" bug class (JSX source resolution, homedir-anchored paths, no
  React imports) is pinned by `tests/package.test.ts`.

## Repository layout

```
packages/waitfeed/     the npm package — publish root (package.json, LICENSE)
  core/                host-agnostic pipeline & rendering decisions
  opencode/ · claude/ · claude-mod/ · agy/ · codex/   the host adapters
  bin.mjs              `npx waitfeed init` onboarding wizard
tests/                 11 suites: unit + built-bundle E2E (plain Node spawns)
frontend/              the Next.js landing page (links here from hero & navbar)
scripts/               feed channel health probe
```

## Development

```bash
npm ci                                  # dev harness: tsc, vitest, esbuild
npm install --legacy-peer-deps          # in packages/waitfeed — the package's own tree
npm run typecheck                       # strict tsc over tests + packages
npm test                                # builds the adapter bundles, runs all suites
npm run preview                         # exactly what npm would publish
```

PRs welcome — keep them small; CI must stay green. See
[`CONTRIBUTING.md`](.github/CONTRIBUTING.md) for setup, the test-first workflow, and
where things live. Notable changes are tracked in
[`CHANGELOG.md`](docs/CHANGELOG.md); to report a vulnerability, follow
[`SECURITY.md`](.github/SECURITY.md) instead of opening a public issue. This project
follows the [Contributor Covenant](.github/CODE_OF_CONDUCT.md).

## Privacy

Settings and local playback data live in `~/.config/waitfeed/`. See the feed modes and privacy details above.

WaitFeed is an independent open-source project and is not affiliated with
OpenCode, Anthropic, Google, or OpenAI. It uses OpenCode's public plugin API,
Claude Code's mods/hooks interface, and the Antigravity and Codex CLI status lines.

## License

MIT.
