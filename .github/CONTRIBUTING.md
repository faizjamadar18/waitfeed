# Contributing to WaitFeed

Thanks for wanting to help. WaitFeed is a small, deliberately scoped tool:
one shared local cache, four host adapters, zero keys. Keeping it that way
is the point — so most contributions are small, and PRs stay easy to review.

## Ground rules

- **Keep it small.** One change per pull request. A focused diff reviews in
  minutes; a broad one sits for weeks.
- **TDD for behavior changes.** Write the failing contract first, make it
  pass, keep the test. Bugs get a regression test that fails before the fix.
- **Zero warnings.** No unused imports or variables, no stray files, no
  debug output left behind.
- **Stay observational.** WaitFeed never modifies prompts, tools, or agent
  behavior, and never swallows a keystroke. Display code must never block or
  crash the host terminal.
- **Keyless by design.** The terminal package needs no keys. Never commit
  credentials or ship them with the package.

Read [`AGENTS.md`](../AGENTS.md) for the architecture and the hard-won gotchas
before touching the adapters — it will save you a debugging session.

## Getting set up

Requires Node 26 LTS or later.

```bash
npm ci                            # dev harness: tsc, vitest, esbuild
cd packages/waitfeed              # the published package resolves its own tree
npm install --legacy-peer-deps    # the undici override needs this flag
cd ../..

npm run typecheck                 # strict tsc over tests + packages
npm test                          # builds the adapter bundles, runs every suite
npm run preview                   # exactly what npm would publish
```

The optional Express server runs on your computer. The four terminal tools
still use the local daemon. Install the package dependencies above first,
since the backend reuses the same readers. From the repo root, run

```bash
npm --prefix backend ci
npm --prefix backend start
```

Open <http://127.0.0.1:3001/health> to check for `OK`. Press Ctrl+C to stop
the server. The health check needs no database or account.

For PostgreSQL development, create a dedicated empty local database named
`waitfeed`. Set `DATABASE_URL` to its PostgreSQL connection URL in the
Git-ignored `backend/.env` file. An existing shell variable takes precedence.
Keep the file private. Run these commands from the repo root after installing
backend dependencies.

```bash
npm --prefix backend run db:generate  # generate Prisma Client after install or schema changes
npm --prefix backend test             # check collection, ranking and the feed API
npm --prefix backend run db:migrate   # apply pending migrations to the selected database
npm --prefix backend run test:db      # test imports and cleanup using sample stories
```

Use a development database for this test. It rolls back the sample rows,
but PostgreSQL can still advance its article ID counter. Run
`npm --prefix backend run typecheck` after generating the client.

### Collect news locally

Run either command from the repo root after setting up PostgreSQL.

```bash
npm --prefix backend run collect                 # all enabled sources
npm --prefix backend run collect -- HN "The Verge"  # only these two
```

Each run checks only sources that are due, saves up to 30 stories per
source and exits. PostgreSQL keeps one copy of a link with each source's
own score. Headlines are saved before any optional page previews. There is
no background timer. The server listens on localhost by default.

The minimum wait is 5 minutes for Hacker News (`HN`), 15 for DEV.to
(`DEV`), 30 for GitHub (`GH`) and 10 each for `TechCrunch` and `The Verge`.
Keep the publisher name, original feed text and direct link when displaying
[TechCrunch](https://techcrunch.com/rss-terms-of-use/) and
[The Verge](https://www.pmc.com/terms-of-use/) stories.

The server skips Reddit by default. Only after [Reddit approves access](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy)
to the Programming feed, set the shell variable `WAITFEED_REDDIT_APPROVED=true`
to enable `R/PROG` (10 minutes). Reddit Machine Learning and
[Ars Technica](https://arstechnica.com/rss-feeds/) remain off pending permission.

### Prepare a batch for one computer

Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in
`backend/.env` alongside `DATABASE_URL`. Use the read/write REST token.
Keep these values on the backend. The terminal package needs no credentials.
With both Redis settings absent, the standalone collection command still
works directly with PostgreSQL for local development.

Run `npm --prefix backend run collect -- DEV` twice. With Redis configured,
the command creates a random ID in `~/.config/waitfeed/device-id`. The first
run checks DEV.to if due, ranks up to 200 eligible stories from PostgreSQL
and keeps up to 20 picks for this ID in Redis for five minutes. With the
same source choices and available picks, the next run should show `redis`
without downloading or ranking again. Preparing picks never marks them as
displayed. The four terminal tools use local news by default.

Each site still has one shared download lock that expires after 90 seconds.
Other requests can use saved PostgreSQL stories during an update. The
backend can remember displayed IDs separately per computer until each story
ages out. Waiting IDs are excluded from selection without being marked
displayed. If Redis is unreachable, the backend reads PostgreSQL and skips
downloads. SQLite still checks each link against seven days of local history.
The `compare` command still reads PostgreSQL directly.

### Request stories from the local server

After setting up PostgreSQL and Redis, start the backend and send JSON to
`POST http://127.0.0.1:3001/v1/feed` with `Content-Type: application/json`.
Generate a random UUID v4 once per computer and reuse it across requests.

```json
{
  "deviceId": "c52cfded-3d8b-4501-830a-44437dada3ed",
  "sources": ["HN", "DEV"]
}
```

Use the built-in site IDs listed above. An empty list clears the picks.
The reply contains up to 20 ranked stories in `items`. On the next request,
include the IDs returned by the server for any stories already displayed
(`displayedIds`, up to 200), currently playing (`playingId`) or waiting
(`waitingIds`, up to 90). Only displayed stories enter the computer's history.

If `historySaved` is false, resend the displayed IDs next time. Repeating
a report is safe. If no stories qualify, wait for `retryAfterSeconds`
before asking again.

### Try backend mode on one computer

Use a development build with the updated scheduler. After the database and
Redis setup above, set `WAITFEED_BACKEND_URL=http://127.0.0.1:3001` in the environment that starts the daemon. Then run `npm --prefix backend start` and leave it running.
Set `"backend": true` at the top level of `~/.config/waitfeed/config.json`.
Keep your existing settings. The daemon reads this setting on the next
activity update. Remove it or set it to `false` to return to local mode.

The daemon uses your existing news choices. With backend mode on, the setup
wizard also offers TechCrunch and The Verge. You can also set
`"techcrunch": true` or `"theverge": true` inside `sources`.
The server skips Reddit until approved. Only the random computer ID,
selected sites and story IDs go to the configured server.

During work the daemon asks for more when fewer than three stories are
waiting. After a break it checks again if the batch is at least 15 minutes
old. New stories go behind the waiting ones. SQLite keeps up to 90 stories
including recent displays. If the server is offline, playback continues
with usable saved stories. The ticker hides when the queue runs out.

### Try the backend on Render

1. Apply the Prisma migrations to Neon before deploying. The Render build
   generates the Prisma client and leaves the database schema alone.
2. In Render, choose **New → Blueprint** and connect the repository on
   `main`. Keep `render.yaml` at the repository root. The server imports
   shared code from outside `backend/`.
3. Enter the pooled Neon `DATABASE_URL` and the Upstash REST values
   `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Render.
   Review the single free Singapore web service and deploy.
4. Open `/health` on the service URL. An `OK` confirms the server is up.
   Test a feed request separately to check the database and Redis.
5. For a hosted trial, use the updated scheduler with `"backend": true`.
   Set `WAITFEED_BACKEND_URL` to the public HTTPS origin without a path
   in the environment that starts the shared daemon. Restart the daemon
   after changing this value. Unset it to use WaitFeed’s hosted service again.
   Keep all database and Redis credentials off the client.

### Compare story order

After collection, run `npm --prefix backend run compare` for all enabled
sources or `npm --prefix backend run compare -- HN DEV GH` for a subset.
The command reads saved stories without fetching news or changing the database.

The backend selects the newest 200 distinct links at most from the last
72 hours. It ranks them by 80% freshness and 20% popularity, comparing
scores within each source. A shared link uses its best standing. Missing
or incomparable scores add zero popularity points.

After four consecutive scored stories, the next spot goes to an unscored
source if possible. Those sources take turns within the list. Any unscored
story resets the count. A reported zero counts as a score. The comparison
shows the first 20 positions beside newest-first order and flags reserved
spots.

The landing page lives in `frontend/` and is its own npm project:

```bash
npm run frontend:dev              # next dev
npm run frontend:lint
npm run frontend:build
```

## Where things live

```
packages/waitfeed/core/       host-agnostic decisions: feeds, enrich, junk
                              filter, cache pipeline, config, ticker rendering
packages/waitfeed/opencode/   OpenCode TUI plugin + /feed reader
packages/waitfeed/claude/     Claude Code data cycle
packages/waitfeed/claude-mod/ Claude Code band card + /feed pane
packages/waitfeed/agy/        Antigravity statusline
packages/waitfeed/codex/      Codex CLI status line provider and installer
packages/waitfeed/bin.mjs     the `npx waitfeed` init/remove wizard
tests/                        vitest suites (unit + built-bundle E2E)
backend/                      standalone Express server for local development
frontend/                     the Next.js landing page + docs
scripts/                      feed channel health probe
```

Decisions belong in `core/`; adapters are thin glue. If you find yourself
duplicating host-agnostic logic into an adapter, it belongs in `core/`
instead.

## Design one interaction past the literal ask

Before shipping UI, think through the conflicts it creates: what moves a
cursor whose natural keys are already bound, what the on-screen hint must
say, what overrides what at the edges. A shipped hint only promises what it
literally shows.

## Commits

Conventional Commits syntax (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`,
`refactor:`), imperative mood, scoped where it helps
(`feat(frontend): ...`). Keep the subject line meaningful.

## Reporting

- **Bugs and ideas** — use the [issue templates](https://github.com/faizjamadar18/waitfeed/issues/new/choose).
- **Security** — do not open a public issue; follow [`SECURITY.md`](SECURITY.md).

By participating you agree to the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
