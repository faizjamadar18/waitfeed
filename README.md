# WaitFeed

[![CI](https://img.shields.io/github/actions/workflow/status/faizjamadar18/waitfeed/ci.yml?label=CI&style=flat-square&branch=main)](https://github.com/faizjamadar18/waitfeed/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/waitfeed?style=flat-square&label=npm&color=fcaa2d)](https://www.npmjs.com/package/waitfeed)
[![npm downloads](https://img.shields.io/npm/dm/waitfeed?style=flat-square&label=downloads)](https://www.npmjs.com/package/waitfeed)
[![license](https://img.shields.io/npm/l/waitfeed?style=flat-square&label=license)](./LICENSE)
[![node](https://img.shields.io/node/v/waitfeed?style=flat-square&label=node)](./packages/waitfeed/package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](./CONTRIBUTING.md)

> While your AI coding agent works, a slim news ticker appears in your
> terminal — above the prompt in **OpenCode** and **Claude Code**, in the
> **Google Antigravity** and **Codex CLI** status lines.
> It's gone the moment the agent stops — which is when you start typing.
> In OpenCode and Claude Code, `/feed` opens a fullscreen reader.
> One key hides the card while the agent works (`Ctrl+O` in OpenCode,
> `Ctrl+N` in Claude Code; `npx waitfeed toggle` anywhere). **100% local.
> No ads, no accounts, no server, no API keys.**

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
- **Claude Code** — the wizard stages the mod (the news card in the band
  above the prompt, plus the `/feed` reader) and the data-cycle hook, and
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
| OpenCode | above the prompt | headline + the feed's own description + origin link | `/feed` fullscreen reader — j/k move, Enter opens the link, keys 1–4 toggle channels |
| Claude Code | band above the prompt | headline + feed description + origin link | `/feed` pane — arrows move, Enter opens the link; channel toggles via `config.json` |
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
- **Keyless by design.** Hacker News · dev.to · GitHub trending · Reddit
  r/programming, plus your own RSS/Atom feeds (`rssUrls` in
  `~/.config/waitfeed/config.json`, shown with an `RSS` badge). Every host
  renders the same card — the headline, the feed's own description, and the
  origin link. No API, no key, no LLM in the loop.

Configuration is deliberately small — one file, `~/.config/waitfeed/config.json`:

| Key | Default | Meaning |
| --- | --- | --- |
| `sources` | all on | per-channel switches: `hn`, `devto`, `github`, `reddit` |
| `rssUrls` | `[]` | your own RSS/Atom feeds (max 10; always run, `RSS` badge) |
| `dwellSeconds` | `20` | card hold time during a run (5–120s) |
| `newsMode` | `"auto"` | `"auto"` follows the agent, `"hide"` forces the card off even mid-run; `"show"` is a legacy alias of `"auto"`. Nothing renders at idle |
| `newsModes` | — | optional per-host overrides (`opencode`/`claude`/`agy`/`codex`), written by `npx waitfeed hide <host>` |

WaitFeed checks popular Hacker News and DEV stories and star-ranked GitHub
repositories first. It checks for new hits and looks deeper in the rankings
when the queue runs low. Reddit and custom RSS feeds keep their usual order
at fetch time. The ticker shows the newest queued stories first.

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
 Hacker News · dev.to · GitHub · Reddit · your RSS
     │  fetch → enrich → drop junk      (SQLite coordinates refreshes)
     ▼
 ~/.config/waitfeed/waitfeed.db
     │  publish cache.json and reader-state.json for display
     │
     ├─ opencode/   OpenTUI Solid slot renders the cards; /feed reader
     ├─ claude/ · claude-mod/
     │              the mod draws the card in the band above the prompt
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
[`CONTRIBUTING.md`](CONTRIBUTING.md) for setup, the test-first workflow, and
where things live. Notable changes are tracked in
[`CHANGELOG.md`](CHANGELOG.md); to report a vulnerability, follow
[`SECURITY.md`](SECURITY.md) instead of opening a public issue. This project
follows the [Contributor Covenant](CODE_OF_CONDUCT.md).

## Privacy

Everything lives locally in `~/.config/waitfeed/`. The daemon contacts
enabled feeds and can visit linked pages for missing descriptions. It checks
Hacker News every 5 minutes, Reddit and RSS every 10, DEV every 15 and
GitHub every 30 while active. With fewer than five upcoming stories it can
check sooner, at most once per minute per feed. No telemetry or accounts.

WaitFeed is an independent open-source project and is not affiliated with
OpenCode, Anthropic, Google, or OpenAI. It uses OpenCode's public plugin API,
Claude Code's mods/hooks interface, and the Antigravity and Codex CLI status lines.

## License

MIT.
