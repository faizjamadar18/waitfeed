export interface DocsNavItem {
  id: string;
  label: string;
  summary: string;
  group: string;
}

export interface DocsNavGroup {
  title: string;
  items: DocsNavItem[];
}

/** Keep this in step with packages/waitfeed/package.json. */
export const WAITFEED_VERSION = "2.0.0";

export const DOCS_NAV_GROUPS: DocsNavGroup[] = [
  {
    title: "Get started",
    items: [
      {
        id: "overview",
        label: "Overview",
        summary: "What WaitFeed does and where the card appears",
        group: "Get started",
      },
      {
        id: "quickstart",
        label: "Quickstart",
        summary: "Install once and see your first card",
        group: "Get started",
      },
      {
        id: "architecture",
        label: "How it works",
        summary: "Shared local storage, sources, and visibility rules",
        group: "Get started",
      },
    ],
  },
  {
    title: "Agents",
    items: [
      {
        id: "agent-claude",
        label: "Claude Code",
        summary: "StatusLine footer, /feed pane, Ctrl+N",
        group: "Agents",
      },
      {
        id: "agent-codex",
        label: "Codex CLI",
        summary: "MCP statusline footer and shell toggles",
        group: "Agents",
      },
      {
        id: "agent-opencode",
        label: "OpenCode",
        summary: "Prompt card, /feed popup, Ctrl+O",
        group: "Agents",
      },
      {
        id: "agent-agy",
        label: "Antigravity",
        summary: "Statusline card and shell toggles",
        group: "Agents",
      },
    ],
  },
  {
    title: "Feeds",
    items: [
      {
        id: "feeds-builtin",
        label: "Channels & Sources",
        summary: "HN, Dev.to, GitHub, Reddit, plus TechCrunch & The Verge",
        group: "Feeds",
      },
    ],
  },
  {
    title: "Configure",
    items: [
      {
        id: "config-schema",
        label: "config.json",
        summary: "Keys, backend opt-in, defaults, and fallbacks",
        group: "Configure",
      },
      {
        id: "config-storage",
        label: "Local data",
        summary: "Local database, snapshots, and background state",
        group: "Configure",
      },
    ],
  },
  {
    title: "Reference",
    items: [
      {
        id: "cli-init",
        label: "CLI",
        summary: "init, show, hide, toggle, auto, and remove",
        group: "Reference",
      },
      {
        id: "faq",
        label: "FAQ",
        summary: "Common questions and troubleshooting",
        group: "Reference",
      },
    ],
  },
];

/** The single source of truth for scrollspy, navigation, and search targets. */
export const DOCS_SECTION_IDS = DOCS_NAV_GROUPS.flatMap((group) =>
  group.items.map((item) => item.id)
);

export interface AgentGuide {
  key: "claude" | "codex" | "opencode" | "agy";
  id: string;
  name: string;
  summary: string;
  where: string;
  readMore: string;
  toggle: string;
  requires: string;
  notes: string[];
  setup?: {
    label: string;
    filename: string;
    language: string;
    code: string;
  };
}

export const AGENT_GUIDES: AgentGuide[] = [
  {
    key: "claude",
    id: "agent-claude",
    name: "Claude Code",
    summary: "Native StatusLine footer card below the prompt and a /feed reader pane.",
    where:
      "Claude Code's native `StatusLine` hook below the prompt (up to 5 rows), gated on `isWorking`.",
    readMore:
      "Type `/feed` for a sticky-cursor reader pane: ↑/↓ or wheel moves cursor, Enter opens the link (leaves history untouched), Esc closes.",
    toggle:
      "`Ctrl+N` runs `/waitfeed` to hide or restore just the card mid-run. Use `npx waitfeed toggle claude` from any shell.",
    requires: "Claude Code v2.1.353 or later and Node.js 26 LTS.",
    notes: [
      "The card disappears when the turn ends, when Claude waits on you, or when you press Esc.",
      "WaitFeed doesn't install a `statusLine` shell command; `npx waitfeed init` stages `scheduler.mjs` + `claude-mod/` under `~/.claude/waitfeed/`, adds `SessionStart` (`--cycle`) + `env.CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`, and binds `Ctrl+N` if free.",
      "Re-running `init` prunes legacy WaitFeed statusline entries; foreign hooks stay untouched.",
    ],
  },
  {
    key: "codex",
    id: "agent-codex",
    name: "Codex CLI",
    summary: "Custom MCP status line footer while Codex works.",
    where:
      "Codex CLI's custom footer (`ui://waitfeed/footer`) while `thread.agent.state` is `working` or `thinking`.",
    readMore:
      "Ctrl+Click (Cmd+Click on macOS) any headline link, or toggle visibility via `npx waitfeed toggle codex`.",
    toggle:
      "No host keybinding; run `npx waitfeed toggle codex` (or `hide` / `show` / `auto`) from any shell.",
    requires: "Codex CLI with custom status lines (e.g. rust-v0.177.4+) and Node.js 26 LTS.",
    notes: [
      "Preserves built-in footer items (model, reasoning, project, context usage) below the story card.",
      "If Custom status line is disabled, enable it in `/experimental` and restart Codex.",
      "If another status line provider is active, pick WaitFeed in `/statusline` after restarting.",
      "`npx waitfeed init` registers `waitfeed` in `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`) and stages bundles in `~/.codex/waitfeed/`.",
    ],
    setup: {
      label: "Codex config.toml entries",
      filename: "~/.codex/config.toml",
      language: "toml",
      code: `[mcp_servers.waitfeed]
command = "node"
args = ["~/.codex/waitfeed/statusline.mjs"]

[features]
tui_extensions_statusline = true

[tui]
status_line_provider = { server = "waitfeed", tool = "waitfeed_statusline" }`,
    },
  },
  {
    key: "opencode",
    id: "agent-opencode",
    name: "OpenCode",
    summary: "Above-prompt card and a native /feed popup.",
    where:
      "The composer's top slot, directly above the prompt, while the agent executes.",
    readMore:
      "Type `/feed`. OpenCode's native popup handles search and scrolling; choose the Sources row to toggle channels.",
    toggle:
      "`Ctrl+O` hides or restores the card during a run. The dismissal lasts the current turn.",
    requires: "OpenCode with the v2 plugin API and Node.js 26 LTS.",
    notes: [
      "OpenCode talks to the shared local daemon and reads generated snapshots (`cache.json` and `reader-state.json`) for `/feed` and offline fallback — it never fetches feeds directly.",
      "At idle, the prompt and footer stay completely untouched.",
      "Choosing `Sources` in `/feed` toggles built-in channels and saves immediately to `config.json`; a disabled channel is not contacted by the next fetch.",
    ],
    setup: {
      label: "Manual plugin setup",
      filename: "opencode.jsonc",
      language: "json",
      code: `{
  "plugins": ["waitfeed"]
}`,
    },
  },
  {
    key: "agy",
    id: "agent-agy",
    name: "Antigravity",
    summary: "Statusline card for active agent states.",
    where:
      "The Antigravity statusline while `agent_state` is `working`, `tool_use`, or `reviewing`.",
    readMore:
      "Ctrl+Click a headline link to open it. On macOS, use Cmd+Click.",
    toggle:
      "AGY has no keybinding API. Run `npx waitfeed toggle agy` (or `hide` / `show` / `auto`) from any shell.",
    requires: "Google Antigravity with the `agy` statusline and Node.js 26 LTS.",
    notes: [
      "Splash, idle, error, and unknown states print nothing.",
      "init stages the statusline bundle and points `~/.gemini/antigravity-cli/settings.json` at it.",
      "Shares the local background process, shared store (`waitfeed.db`), and channel settings with the other hosts.",
    ],
  },
];

export const BUILTIN_CHANNELS = [
  {
    badge: "HN",
    name: "Hacker News",
    description: "Top stories and discussions from news.ycombinator.com.",
    sourceUrl: "news.ycombinator.com",
    interval: "5 min",
    retention: "36 h",
  },
  {
    badge: "DEV",
    name: "Dev.to",
    description: "Practical posts, tutorials, and writeups from dev.to.",
    sourceUrl: "dev.to",
    interval: "15 min",
    retention: "3 d",
  },
  {
    badge: "GH",
    name: "GitHub Trending",
    description: "Repositories created in the last 7 days, ranked by stars.",
    sourceUrl: "github.com",
    interval: "30 min",
    retention: "7 d",
  },
  {
    badge: "REDDIT",
    name: "Reddit r/programming",
    description: "Community threads from reddit.com/r/programming.",
    sourceUrl: "reddit.com/r/programming",
    interval: "10 min",
    retention: "36 h",
  },
];

export const BACKEND_CHANNELS = [
  {
    badge: "TC",
    name: "TechCrunch",
    description: "Startups, AI & venture news from techcrunch.com.",
    sourceUrl: "techcrunch.com",
    cadence: "10 min (backend)",
    retention: "72 h",
  },
  {
    badge: "VERGE",
    name: "The Verge",
    description: "Tech culture, platforms & hardware from theverge.com.",
    sourceUrl: "theverge.com",
    cadence: "10 min (backend)",
    retention: "72 h",
  },
];

export interface ConfigOption {
  key: string;
  type: string;
  defaultValue: string;
  description: string;
}

export const CONFIG_OPTIONS: ConfigOption[] = [
  {
    key: "backend",
    type: "boolean",
    defaultValue: "false",
    description:
      "Optional opt-in for the local feed backend (`http://127.0.0.1:3001/v1/feed`), unlocking `techcrunch`, `theverge`, and blended ranking.",
  },
  {
    key: "setupDone",
    type: "boolean",
    defaultValue: "false",
    description:
      "Onboarding flag. `init` writes `true`; OpenCode also sets it when it saves a channel switch.",
  },
  {
    key: "sources",
    type: "object",
    defaultValue: "built-ins true",
    description:
      "Per-channel switches: `hn`, `devto`, `github`, `reddit`, plus `techcrunch` and `theverge` when `backend` is `true`.",
  },
  {
    key: "dwellSeconds",
    type: "number",
    defaultValue: "12",
    description:
      "Seconds each card stays while the agent works. Clamped to 5–120.",
  },
  {
    key: "newsMode",
    type: '"auto" | "show" | "hide"',
    defaultValue: '"auto"',
    description:
      "Default visibility. `show` is a legacy alias of `auto`; nothing renders at idle.",
  },
  {
    key: "newsModes",
    type: "object (optional)",
    defaultValue: "—",
    description: "Per-host overrides: `opencode`, `claude`, `agy`, `codex`.",
  },
];

export interface CliCommand {
  command: string;
  summary: string;
  note?: string;
}

export const CLI_COMMANDS: CliCommand[] = [
  {
    command: "npx waitfeed init",
    summary:
      "Detect installed hosts, choose agents and channels, stage integrations, and write config. Re-running is safe.",
    note: "With no command, the CLI also runs init.",
  },
  {
    command: "npx waitfeed show [host]",
    summary: "Restore the card: visible while the agent works.",
    note: "`show` is an alias of `auto`.",
  },
  {
    command: "npx waitfeed hide [host]",
    summary: "Force the card off, even mid-run.",
  },
  {
    command: "npx waitfeed toggle [host]",
    summary: "Flip between `hide` and `auto`.",
  },
  {
    command: "npx waitfeed auto [host]",
    summary: "Return to busy-only behavior.",
  },
  {
    command: "npx waitfeed remove",
    summary: "Remove integrations and delete `~/.config/waitfeed/`.",
    note: "`--keep-data` keeps settings, local history, and snapshots.",
  },
  {
    command: "npx waitfeed --version",
    summary: "Print the installed package version.",
  },
];

export interface LocalFile {
  path: string;
  role: string;
  detail: string;
  retention: string;
}

export const LOCAL_FILES_EXPLAINED: LocalFile[] = [
  {
    path: "~/.config/waitfeed/waitfeed.db",
    role: "Local store",
    detail:
      "Story queue, per-provider schedules, rotation clock, and display history.",
    retention: "90 items · 7 d history",
  },
  {
    path: "~/.config/waitfeed/config.json",
    role: "Settings",
    detail:
      "Channel switches, optional backend flag, dwell time, and visibility modes.",
    retention: "Until removed",
  },
  {
    path: "~/.config/waitfeed/cache.json",
    role: "Queue snapshot",
    detail: "Atomically generated from the local store for quick reads.",
    retention: "Live snapshot",
  },
  {
    path: "~/.config/waitfeed/reader-state.json",
    role: "History snapshot",
    detail: "Generated snapshot of 7-day display history.",
    retention: "7 d",
  },
  {
    path: "~/.config/waitfeed/device-id",
    role: "Backend ID",
    detail: "Random UUIDv4 created only if you opt into `backend: true`.",
    retention: "Until removed",
  },
];

export const BEGINNER_FAQS = [
  {
    q: "Why is no card showing?",
    a: "WaitFeed is quiet at idle. Start a task in your agent and give the first fetch a few seconds. If you previously ran `npx waitfeed hide`, run `npx waitfeed show` or `toggle` (in Codex CLI, also check `/experimental` and `/statusline`).",
  },
  {
    q: "Does it use tokens, API keys, or my code?",
    a: "No. WaitFeed fetches stories from the sources you enable and stores them locally. It never reads your prompts or source files.",
  },
  {
    q: "Can I use it with more than one agent?",
    a: "Yes. Claude Code, Codex CLI, OpenCode, and Antigravity all share `~/.config/waitfeed/waitfeed.db` through one local background process (`daemon.sock` or a Windows named pipe). Active sessions stay in sync and never race on downloads.",
  },
  {
    q: "How do I change which sources appear (including TechCrunch & The Verge)?",
    a: "Run `npx waitfeed init` and select the channels you want. In OpenCode, you can also open `/feed` and choose `Sources`. To enable `TechCrunch` and `The Verge`, set `\"backend\": true` in `~/.config/waitfeed/config.json` and re-run `npx waitfeed init` (or toggle `techcrunch` / `theverge` in `sources`). Your choices apply across all four tools.",
  },
  {
    q: "Why does WaitFeed require Node.js 26 LTS (and what about @opentui/core warnings)?",
    a: "WaitFeed v2 uses built-in local storage features in Node.js 26 LTS so there are no native add-ons to compile. If you run `npm install waitfeed` directly, npm may print an engine warning for `@opentui/core` — that dependency is OpenCode's TUI runtime inside OpenCode itself. Use `npx waitfeed init` to set up hosts cleanly.",
  },
  {
    q: "How do I upgrade from WaitFeed 1.x JSON?",
    a: "Install Node.js 26 LTS, close older sessions, and run `npx waitfeed init` to update staged hooks and bundles. WaitFeed automatically migrates existing stories and history into the local store, retires legacy `rssUrls`, and keeps automatic backups of your previous JSON files.",
  },
  {
    q: "Can I hide one agent without hiding the others?",
    a: "Yes. `npx waitfeed hide claude` or `npx waitfeed toggle codex` writes that host's entry under `newsModes`; the other hosts keep their own mode.",
  },
  {
    q: "Can the card stay on at idle?",
    a: "No. `auto` and `show` only render while the agent is busy; `hide` forces it off. Every host is quiet when idle.",
  },
  {
    q: "What does remove delete?",
    a: "`npx waitfeed remove` removes WaitFeed's entries and staged files from each host (including Claude hooks, Codex `config.toml` entries, OpenCode, and Antigravity), then deletes `~/.config/waitfeed/`. Add `--keep-data` to keep the data folder. Other plugins and hooks are untouched.",
  },
  {
    q: "What happens if config.json is invalid?",
    a: "Unknown keys (including legacy `rssUrls`) and invalid values are ignored; missing values fall back to defaults. A hand-edited file cannot break the ticker.",
  },
];
