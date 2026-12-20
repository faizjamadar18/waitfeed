# Security Policy

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

Use GitHub's private vulnerability reporting:
[**Report a vulnerability**](https://github.com/faizjamadar18/waitfeed/security/advisories/new) on this
repository. That channel is visible only to the maintainer until a fix is
ready and a coordinated disclosure is agreed.

If you cannot use GitHub, open a minimal issue that says only that you have a
security report and would like a private channel — do not include details.

You can expect an initial response within a few days. Please include:

- what the issue is and how it can be triggered,
- the affected version(s) and host (OpenCode / Claude Code / Antigravity / Codex CLI),
- a minimal reproduction if you have one.

## Supported versions

Fixes land on the latest published release. Older versions are not
patched — upgrade to the newest `waitfeed`.

## Scope and design notes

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

- **Fetched content is untrusted display data.** Headlines and descriptions
  are rendered as text. If you find a path where feed content is interpreted
  as a command, a path, or code rather than shown, that is a vulnerability —
  report it.
- **Write-through only where intended.** `npx waitfeed init` / `remove` edit
  host config files and the shared data dir at `~/.config/waitfeed/`. Paths
  must stay anchored there; anything that escapes that directory is a bug.

Reports about a third-party feed serving unwanted content are not security
issues — the news comes from live public sources you choose to enable.
