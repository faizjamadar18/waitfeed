# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries begin with `1.3.0`. The project's earlier releases (`1.0.0` → `1.2.0`)
predate this file; their history lives in the git log and on
[npm](https://www.npmjs.com/package/waitfeed?activeTab=versions).

## [3.0.0] - Unreleased

- New installs use the hosted feed. Use `npx waitfeed init --local` for
  direct downloads or `npx waitfeed init --hosted` to switch an existing install.
- Hosted mode shares a random device ID, source selections and story IDs
  with WaitFeed. It adds optional TechCrunch and The Verge feeds.
- Custom RSS has been removed. Reddit is available in direct mode.
- All four tools share playback with a 12-second default for new setups.

## [2.0.0] - 2026-12-18

### Breaking changes

- WaitFeed now requires Node.js 26 or later for built-in SQLite. Close older
  sessions and run `npx waitfeed@latest init` after upgrading.

### Added

- Codex CLI setup, status line support and removal alongside OpenCode,
  Claude Code and Antigravity.
- A shared local daemon that coordinates news rotation across active sessions.
- Popular stories, paginated refills and seven days of duplicate protection.

### Changed

- Migrated local feed data to SQLite. JSON files remain available as display
  snapshots for the terminal integrations.

## [1.3.0] - 2026-11-17

### Added

- **Claude Code host** — the news card rides the host's `AbovePrompt` band
  (`claude-mod`), shown only while Claude works and gone on turn end, Esc, or
  a wait-on-the-user, plus a `/feed` reader pane. The `claude/` adapter runs
  the shared data cycle.
- **Landing page and docs** — a Next.js 16 site with an animated hero, feature
  grid, FAQ, and a full `/docs` manual covering every host, the shared config
  file, and the pipeline.

### Changed

- Unified `newsMode` behavior across all three hosts, and expanded the test
  suites (unit + built-bundle E2E).

### Fixed

- Claude mod contract tests, and Tailwind `cssConflict` warnings on the site.
