// CLI onboarding tests — validates multi-agent detection, configuration,
// and CLI flags for npx waitfeed init.
import { describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { requestFeed, stopDaemon } from "../packages/waitfeed/core/daemon-client"
import {
  detectOpenCode,
  detectAgy,
  detectClaude,
  registerCodex,
  removeCodex,
  stripJsoncComments,
  registerOpenCodePlugin,
  registerAgyPlugin,
  registerClaudePlugin,
  registerClaudeKeybindings,
  removeOpenCodePlugin,
  removeAgyPlugin,
  removeClaudePlugin,
  removeClaudeKeybindings,
  removeWaitFeedData,
  saveWaitFeedUserConfig,
  setNewsMode,
  toggleNewsMode,
  countLinesRows,
  renderBanner,
  renderNextSteps,
} from "../packages/waitfeed/bin.mjs"

const PKG = join(import.meta.dirname, "..", "packages", "waitfeed")
const BIN = join(PKG, "bin.mjs")

it("fresh init stays offline and repeat setup retires an existing daemon even without custom feeds", { timeout: 20000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "wf-setup-"))
  const dir = join(home, ".config", "waitfeed")
  const config = join(dir, "config.json")
  const env = { ...process.env, USERPROFILE: home, HOME: home, CODEX_HOME: join(home, ".codex") }
  const init = (...flags: string[]) => {
    const result = spawnSync(process.execPath, [BIN, "init", ...flags], { env, encoding: "utf8" })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain("setup skipped")
    return result.stdout
  }
  try {
    for (const path of [".config/opencode", ".gemini", ".claude", ".codex"]) {
      await mkdir(join(home, path), { recursive: true })
    }
    expect(init()).toContain("random device ID")
    const defaults = JSON.parse(await readFile(config, "utf8"))
    expect(defaults.backend).toBe(true)
    expect(defaults.sources).toEqual({ hn: true, devto: true, github: true, reddit: false, techcrunch: false, theverge: false })
    expect(init("--local")).not.toContain("random device ID")
    expect(JSON.parse(await readFile(config, "utf8")).backend).toBe(false)
    expect(init("--hosted")).toContain("random device ID")
    expect(existsSync(join(dir, "waitfeed.db"))).toBe(false)
    const sources = { hn: false, devto: false, github: false, reddit: false }
    await writeFile(config, JSON.stringify({ ...defaults, sources, backend: true }))
    const client = { host: "codex", id: "fixture" } as const
    const first = await requestFeed(dir, { ...client, state: "working" })
    await setNewsMode("hide", dir, "claude")
    expect((await requestFeed(dir, { ...client, state: "idle" })).pid).toBe(first.pid)
    expect(init()).toContain("None (news off)")
    expect(JSON.parse(await readFile(config, "utf8"))).toMatchObject({ sources, backend: true, newsModes: { claude: "hide" } })
    await expect(requestFeed(dir, { ...client, state: "idle" })).rejects.toThrow()
    expect(existsSync(join(dir, "device-id"))).toBe(false)
    await writeFile(config, JSON.stringify({ ...defaults, backend: true, sources: { ...sources, techcrunch: true } }))
    expect(init()).toContain("Active channels: TechCrunch")
  } finally {
    await stopDaemon(dir)
    await rm(home, { recursive: true, force: true })
  }
})

it("init detects all four hosts and preserves local plugins and preferences on repeat setup", { timeout: 20000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "wf init "))
  const codex = join(home, "custom codex")
  const config = join(home, ".config", "waitfeed", "config.json")
  const opencode = join(home, ".config", "opencode", "opencode.jsonc")
  const local = '{\n // local build\n "plugins": ["file:///workspace/packages/waitfeed",], "other": "/*value*/"\n}'
  try {
    for (const dir of [codex, ".claude", ".gemini", ".config/opencode", ".config/waitfeed"]) {
      await mkdir(dir === codex ? dir : join(home, dir), { recursive: true })
    }
    await writeFile(opencode, local)
    const prefs = {
      dwellSeconds: 35, newsModes: { codex: "hide" },
      sources: { hn: false, devto: false, github: false, reddit: false },
    }
    const cache = join(home, ".config", "waitfeed", "cache.json")
    const personal = { id: "old", title: "Private", url: "https://example.org/private", source: "RSS" }
    await writeFile(config, JSON.stringify({ ...prefs, rssUrls: ["https://example.org/feed"] }))
    await writeFile(cache, JSON.stringify({
      items: [personal], fetchedAt: Date.now(), summaries: { [personal.url]: { text: "Private", at: 1 } },
    }))
    const env = { ...process.env, USERPROFILE: home, HOME: home, CODEX_HOME: codex }
    for (let i = 0; i < 2; i++) {
      const result = spawnSync(process.execPath, [BIN, "init"], { env, encoding: "utf8" })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain("Codex CLI ready")
      expect(result.stdout).not.toContain("setup skipped")
      expect(result.stdout).not.toMatch(/RSS|example\.org\/feed|SWE-bench/i)
      const saved = JSON.parse(await readFile(cache, "utf8"))
      expect(saved.items).toEqual([])
      expect(saved.summaries).toEqual({})
    }
    expect(await readFile(opencode, "utf8")).toBe(local)
    expect(JSON.parse(await readFile(config, "utf8"))).toMatchObject(prefs)
    expect(JSON.parse(await readFile(config, "utf8"))).not.toHaveProperty("rssUrls")
    expect((await readFile(join(codex, "config.toml"), "utf8")).match(/\[mcp_servers\.waitfeed\]/g)).toHaveLength(1)
    expect(await readFile(join(home, ".claude/settings.json"), "utf8")).toContain('node \\"')
    expect(await readFile(join(home, ".gemini/antigravity-cli/settings.json"), "utf8")).toContain('node \\"')
  } finally { await rm(home, { recursive: true, force: true }) }
})

it("adds the Codex footer once, respects other settings and reverses setup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wf codex "))
  const path = join(dir, "config.toml")
  const prior = '# my settings\n[features]\nhooks = true\n[tui]\nstatus_line = ["model"]\n'
  try {
    await writeFile(path, prior)
    await registerCodex(dir)
    await registerCodex(dir)
    const result = await readFile(path, "utf8")
    expect(result.match(/\[mcp_servers\.waitfeed\]/g)).toHaveLength(1)
    expect(result).toContain('tool = "waitfeed_statusline"')
    expect(result).toContain("tui_extensions_statusline = true")
    expect(existsSync(join(dir, "waitfeed", "statusline.mjs"))).toBe(true)
    await writeFile(path, result.replace("[mcp_servers.waitfeed]", "[mcp_servers.waitfeed]\nenabled = false"))
    expect((await registerCodex(dir)).enabled).toBe(false)
    expect((await removeCodex(dir)).configured).toBe(true)
    expect(await readFile(path, "utf8")).toBe(prior)
    const foreign = '[tui]\nstatus_line_provider = { server = "other", tool = "footer" }\n'
    await writeFile(path, foreign)
    expect((await registerCodex(dir)).selected).toBe(false)
    await removeCodex(dir)
    expect(await readFile(path, "utf8")).toBe(foreign)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

describe("CLI flag execution", () => {
  it("--help prints the usage with the product tagline", () => {
    const res = spawnSync(process.execPath, [BIN, "--help"], { encoding: "utf8" })
    expect(res.status).toBe(0)
    expect(res.stdout).toContain("WaitFeed")
    expect(res.stdout).toContain("Make Every Agent Wait Count")
    expect(res.stdout).toContain("npx waitfeed init")
  })

  it("--version prints current package version", async () => {
    const pkg = JSON.parse(await readFile(join(PKG, "package.json"), "utf8")) as { version: string }
    const res = spawnSync(process.execPath, [BIN, "--version"], { encoding: "utf8" })
    expect(res.status).toBe(0)
    expect(res.stdout.trim()).toBe(`waitfeed v${pkg.version}`)
  })
})

describe("Agent environment detection helpers", () => {
  it("detectOpenCode returns boolean installation indicator", () => {
    const res = detectOpenCode()
    expect(typeof res.installed).toBe("boolean")
    expect(typeof res.binary).toBe("boolean")
    expect(typeof res.configExists).toBe("boolean")
  })

  it("detectAgy returns boolean installation indicator", () => {
    const res = detectAgy()
    expect(typeof res.installed).toBe("boolean")
    expect(typeof res.binary).toBe("boolean")
  })

  it("detectClaude returns boolean installation indicator", () => {
    const res = detectClaude()
    expect(typeof res.installed).toBe("boolean")
    expect(typeof res.binary).toBe("boolean")
  })
})

describe("JSONC comment stripping", () => {
  it("strips block and inline comments cleanly", () => {
    const raw = `
      // top level comment
      {
        /* block comment */
        "plugins": ["test"] // inline comment
      }
    `
    const clean = stripJsoncComments(raw)
    const parsed = JSON.parse(clean) as { plugins: string[] }
    expect(parsed.plugins).toEqual(["test"])
  })
})

describe("Config writers in isolated environments", () => {
  it("leaves unreadable settings and other Antigravity status lines alone", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-settings-"))
    try {
      for (const [file, register] of [
        ["opencode.jsonc", registerOpenCodePlugin],
        [".claude/settings.json", registerClaudePlugin],
        [".gemini/antigravity-cli/settings.json", registerAgyPlugin],
      ] as const) {
        const path = join(home, file)
        await mkdir(join(path, ".."), { recursive: true })
        await writeFile(path, "{broken")
        await expect(register(home)).rejects.toThrow()
        expect(await readFile(path, "utf8")).toBe("{broken")
      }
      const path = join(home, ".gemini/antigravity-cli/settings.json")
      const prior = '{"statusLine":{"command":"another-tool"}}'
      await writeFile(path, prior)
      await expect(registerAgyPlugin(home)).rejects.toThrow()
      expect(await readFile(path, "utf8")).toBe(prior)
    } finally { await rm(home, { recursive: true, force: true }) }
  })

  it("preserves selected backend publishers when setup changes local channels", async () => {
    const dir = await mkdtemp(join(tmpdir(), "waitfeed-cfg-"))
    try {
      await writeFile(join(dir, "config.json"), JSON.stringify({
        backend: true, sources: { hn: true, techcrunch: true, theverge: true, old: true },
      }))
      const saved = await saveWaitFeedUserConfig({ hn: false }, dir)
      const data = JSON.parse(await readFile(saved, "utf8"))
      expect(data.backend).toBe(true)
      expect(data.sources).toEqual({ hn: false, techcrunch: true, theverge: true })
      await saveWaitFeedUserConfig({ hn: false, techcrunch: false, theverge: false }, dir)
      const off = JSON.parse(await readFile(saved, "utf8"))
      expect(off.sources.techcrunch).toBeFalsy()
      expect(off.sources.theverge).toBeFalsy()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("saveWaitFeedUserConfig creates config.json with provided sources", async () => {
    const dir = await mkdtemp(join(tmpdir(), "waitfeed-cfg-"))
    try {
      const saved = await saveWaitFeedUserConfig({ hn: true, devto: false }, dir)
      expect(existsSync(saved)).toBe(true)
      const data = JSON.parse(await readFile(saved, "utf8")) as {
        setupDone: boolean
        sources: Record<string, boolean>
        dwellSeconds: number
        newsMode: string
      }
      expect(data.setupDone).toBe(true)
      expect(data).toMatchObject({ backend: true })
      await writeFile(saved, JSON.stringify({ setupDone: true }))
      await saveWaitFeedUserConfig({ hn: true }, dir)
      expect(JSON.parse(await readFile(saved, "utf8")).backend).toBeFalsy()
      expect(data.sources.hn).toBe(true)
      expect(data.sources.devto).toBe(false)
      expect(data).not.toHaveProperty("rssUrls")
      expect(data.dwellSeconds).toBe(12)
      expect(data.newsMode).toBe("auto")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("registerOpenCodePlugin creates opencode.jsonc and adds waitfeed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opencode-cfg-"))
    try {
      const res = await registerOpenCodePlugin(dir)
      expect(res.alreadyRegistered).toBe(false)
      expect(existsSync(res.configPath)).toBe(true)
      const data = JSON.parse(await readFile(res.configPath, "utf8")) as { plugins: string[] }
      expect(data.plugins).toContain("waitfeed")

      // Second run detects existing registration without duplicating
      const second = await registerOpenCodePlugin(dir)
      expect(second.alreadyRegistered).toBe(true)
      const secondData = JSON.parse(await readFile(res.configPath, "utf8")) as { plugins: string[] }
      expect(secondData.plugins.filter((p) => p === "waitfeed")).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("registerAgyPlugin stages bundles and registers statusLine hook", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-home-"))
    try {
      const res = await registerAgyPlugin(dir)
      expect(existsSync(join(res.pluginDir, "plugin.json"))).toBe(true)
      expect(existsSync(join(res.pluginDir, "hooks.json"))).toBe(true)
      expect(existsSync(join(res.pluginDir, "dist", "statusline.mjs"))).toBe(true)
      expect(existsSync(join(res.pluginDir, "dist", "scheduler.mjs"))).toBe(true)
      expect(existsSync(res.settingsPath)).toBe(true)

      const settings = JSON.parse(await readFile(res.settingsPath, "utf8")) as {
        statusLine?: { type: string; command: string; stack_with_default: boolean }
      }
      expect(settings.statusLine).toBeDefined()
      expect(settings.statusLine?.type).toBe("command")
      expect(settings.statusLine?.command).toContain("statusline.mjs")
      expect(settings.statusLine?.stack_with_default).toBe(true)

      // Second run is idempotent
      const second = await registerAgyPlugin(dir)
      expect(second.alreadyConfigured).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("registerClaudePlugin stages the cycle bundle + mod and only the SessionStart cycle hook", async () => {
    const dir = await mkdtemp(join(tmpdir(), "claude-home-"))
    try {
      const res = await registerClaudePlugin(dir)
      // The card lives in the mod's band now: the only Node runner staged is
      // the data cycle. There is no statusline bundle any more.
      expect(existsSync(join(res.pluginDir, "dist", "scheduler.mjs"))).toBe(true)
      expect(existsSync(join(res.pluginDir, "dist", "statusline.mjs"))).toBe(false)
      expect(existsSync(res.settingsPath)).toBe(true)

      const settings = JSON.parse(await readFile(res.settingsPath, "utf8")) as {
        statusLine?: unknown
        hooks?: Record<string, Array<{ matcher?: string; hooks?: Array<{ type: string; command: string; async?: boolean }> }>>
        env?: Record<string, string>
      }
      // No statusLine of ours — the band replaced it.
      expect(settings.statusLine, "the card rides the band, not the statusline").toBeUndefined()

      // The ONLY WaitFeed hook: the SessionStart data cycle. Busy/idle gating
      // is the host's own `isWorking` now, so there is no ledger to feed.
      const hooks = settings.hooks ?? {}
      const commandsOf = (event: string): string[] =>
        (hooks[event] ?? []).flatMap((g) => (g.hooks ?? []).map((h) => h.command ?? ""))
      expect(commandsOf("SessionStart").some((c) => c.includes("--cycle"))).toBe(true)
      const allCommands = Object.keys(hooks).flatMap((event) => commandsOf(event))
      for (const stale of ["--heartbeat", "--idle", "--watch", "--interrupt-check"]) {
        expect(allCommands.some((c) => c.includes(stale)), `stale ledger flag ${stale}`).toBe(false)
      }

      // The /feed pane ships inside the staged dir, and init persists it via
      // the env var the mods docs list for runs that can't take --plugin-dir
      // ("Environment, or env in ~/.claude/settings.json").
      const modDir = join(res.pluginDir, "claude-mod")
      for (const rel of [".claude-plugin/plugin.json", "hooks/hooks.json", "hooks/register.js", "README.md"]) {
        expect(existsSync(join(modDir, ...rel.split("/"))), `staged: ${rel}`).toBe(true)
      }
      const env = settings.env ?? {}
      expect(env.CLAUDE_CODE_PLUGIN_DIRS, "the pane dir rides CLAUDE_CODE_PLUGIN_DIRS").toContain(
        res.pluginDir.replace(/\\/g, "/") + "/claude-mod",
      )

      // init also binds ctrl+n to the mod's /waitfeed toggle command.
      const kb = JSON.parse(await readFile(join(dir, ".claude", "keybindings.json"), "utf8")) as {
        bindings?: Array<{ context?: string; bindings?: Record<string, string> }>
      }
      expect(kb.bindings?.find((b) => b.context === "Chat")?.bindings?.["ctrl+n"]).toBe("command:waitfeed")

      // Second run is idempotent — the hook set comes back byte-identical.
      const second = await registerClaudePlugin(dir)
      expect(second.alreadyConfigured).toBe(true)
      const secondSettings = JSON.parse(await readFile(res.settingsPath, "utf8")) as {
        hooks?: Record<string, Array<{ hooks?: Array<{ command: string }> }>>
      }
      expect(secondSettings.hooks).toEqual(hooks)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("registerClaudePlugin prunes a legacy statusLine and the stale ledger hooks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "claude-legacy-"))
    try {
      const marker = join(dir, ".claude", "waitfeed").replace(/\\/g, "/")
      await mkdir(join(dir, ".claude"), { recursive: true })
      await writeFile(
        join(dir, ".claude", "settings.json"),
        JSON.stringify({
          statusLine: { type: "command", command: `node ${marker}/dist/statusline.mjs`, refreshInterval: 2 },
          hooks: {
            SessionStart: [{ hooks: [{ type: "command", command: `node ${marker}/dist/scheduler.mjs --idle` }] }],
            Stop: [
              { hooks: [{ type: "command", command: `node ${marker}/dist/scheduler.mjs --idle` }] },
              { hooks: [{ type: "command", command: "node their-tool.js" }] },
            ],
          },
        }),
        "utf8",
      )

      await registerClaudePlugin(dir)
      const after = JSON.parse(await readFile(join(dir, ".claude", "settings.json"), "utf8")) as {
        statusLine?: unknown
        hooks?: Record<string, Array<{ hooks?: Array<{ command: string }> }>>
      }
      expect(after.statusLine, "our legacy statusLine is pruned").toBeUndefined()
      // Stop: our stale --idle group is gone; the foreign group survives.
      const stop = (after.hooks?.Stop ?? []).flatMap((g) => (g.hooks ?? []).map((h) => h.command))
      expect(stop).toEqual(["node their-tool.js"])
      // SessionStart: the old --idle is replaced by the cycle (never both).
      const ss = (after.hooks?.SessionStart ?? []).flatMap((g) => (g.hooks ?? []).map((h) => h.command))
      expect(ss.some((c) => c.includes("--cycle"))).toBe(true)
      expect(ss.some((c) => c.includes("--idle"))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe("Claude Code ctrl+n keybinding wiring (merged, never clobbered)", () => {
  const readKb = async (home: string) =>
    JSON.parse(await readFile(join(home, ".claude", "keybindings.json"), "utf8")) as {
      $schema?: string
      bindings?: Array<{ context?: string; bindings?: Record<string, string> }>
    }

  it("writes ctrl+n → command:waitfeed into a Chat block, and is idempotent", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-kb-"))
    try {
      const first = await registerClaudeKeybindings(home)
      expect(first.configured).toBe(true)
      const doc = await readKb(home)
      const chat = doc.bindings?.find((b) => b.context === "Chat")
      expect(chat?.bindings?.["ctrl+n"]).toBe("command:waitfeed")

      const second = await registerClaudeKeybindings(home)
      expect(second.alreadyConfigured).toBe(true)
      const again = await readKb(home)
      expect(again.bindings?.filter((b) => b.context === "Chat")).toHaveLength(1)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("upgrades and removes legacy WaitFeed ctrl+n bindings cleanly", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-kb-legacy-"))
    try {
      await mkdir(join(home, ".claude"), { recursive: true })
      await writeFile(
        join(home, ".claude", "keybindings.json"),
        JSON.stringify({ bindings: [{ context: "Chat", bindings: { "ctrl+n": "abovePrompt:toggle" } }] }),
        "utf8",
      )
      const upgraded = await registerClaudeKeybindings(home)
      expect(upgraded.configured).toBe(true)
      expect(upgraded.alreadyConfigured).toBe(false)
      const doc = await readKb(home)
      expect(doc.bindings?.find((b) => b.context === "Chat")?.bindings?.["ctrl+n"]).toBe("command:waitfeed")

      await writeFile(
        join(home, ".claude", "keybindings.json"),
        JSON.stringify({ bindings: [{ context: "Chat", bindings: { "ctrl+n": "command:news" } }] }),
        "utf8",
      )
      const removed = await removeClaudeKeybindings(home)
      expect(removed.configured).toBe(true)
      expect(existsSync(join(home, ".claude", "keybindings.json"))).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("preserves every foreign binding and never retakes a ctrl+n someone else owns", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-kb2-"))
    try {
      await mkdir(join(home, ".claude"), { recursive: true })
      await writeFile(
        join(home, ".claude", "keybindings.json"),
        JSON.stringify({
          bindings: [
            { context: "Chat", bindings: { "ctrl+n": "command:my-thing" } },
            { context: "Global", bindings: { "ctrl+p": "command:other" } },
          ],
        }),
        "utf8",
      )
      const res = await registerClaudeKeybindings(home)
      expect(res.configured).toBe(false)
      expect(res.conflict).toBe(true)
      const doc = await readKb(home)
      expect(doc.bindings?.find((b) => b.context === "Chat")?.bindings?.["ctrl+n"]).toBe("command:my-thing")
      expect(doc.bindings?.find((b) => b.context === "Global")?.bindings?.["ctrl+p"]).toBe("command:other")
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("removal takes back only our entry; foreign keys and blocks survive", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-kb3-"))
    try {
      await registerClaudeKeybindings(home)
      // Add a foreign binding beside ours, then remove.
      const doc = await readKb(home)
      const chat = doc.bindings?.find((b) => b.context === "Chat")
      chat!.bindings!["ctrl+j"] = "command:keep-me"
      await writeFile(join(home, ".claude", "keybindings.json"), JSON.stringify(doc, null, 2), "utf8")

      const res = await removeClaudeKeybindings(home)
      expect(res.configured).toBe(true)
      const after = await readKb(home)
      const afterChat = after.bindings?.find((b) => b.context === "Chat")
      expect(afterChat?.bindings?.["ctrl+n"]).toBeUndefined()
      expect(afterChat?.bindings?.["ctrl+j"]).toBe("command:keep-me")
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("a file holding only our binding is deleted; a missing one is a no-op", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-kb4-"))
    try {
      await registerClaudeKeybindings(home)
      const res = await removeClaudeKeybindings(home)
      expect(res.configured).toBe(true)
      expect(existsSync(join(home, ".claude", "keybindings.json"))).toBe(false)

      const missing = await removeClaudeKeybindings(home)
      expect(missing.configured).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe("the shared show/hide switch (npx waitfeed show | hide | toggle)", () => {
  it("never resets existing source choices when a settings file cannot be parsed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-mode-unreadable-"))
    try {
      const path = join(dir, "config.json")
      const partial = '{"sources":{"hn":false},'
      await writeFile(path, partial)
      await expect(toggleNewsMode(dir, "codex")).rejects.toThrow("File left unchanged")
      expect(await readFile(path, "utf8")).toBe(partial)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("setNewsMode preserves other preferences and drops retired subscriptions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-mode-"))
    try {
      await writeFile(join(dir, "config.json"), JSON.stringify({
        sources: { hn: true, devto: false }, rssUrls: ["https://example.org/private"],
      }))
      const res = await setNewsMode("hide", dir)
      expect(res.mode).toBe("hide")
      const data = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as {
        newsMode: string
        sources: Record<string, boolean>
      }
      expect(data.newsMode).toBe("hide")
      expect(data.sources.hn).toBe(true)
      expect(data.sources.devto).toBe(false)
      expect(data).not.toHaveProperty("rssUrls")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("toggle flips what the host shows: auto/hide → hide → auto → hide", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-mode2-"))
    try {
      // No config yet: the default auto is treated as visible → hide.
      const first = await toggleNewsMode(dir)
      expect(first.mode).toBe("hide")
      const second = await toggleNewsMode(dir)
      expect(second.mode).toBe("auto")
      const third = await toggleNewsMode(dir)
      expect(third.mode).toBe("hide")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("CLI show / hide / toggle write the shared mode under the faked home", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-mode-e2e-"))
    const env = { ...process.env, HOME: home, USERPROFILE: home }
    const cfgPath = join(home, ".config", "waitfeed", "config.json")
    const readMode = async () =>
      (JSON.parse(await readFile(cfgPath, "utf8")) as { newsMode: string }).newsMode
    try {
      const hide = spawnSync(process.execPath, [BIN, "hide"], { encoding: "utf8", env })
      expect(hide.status).toBe(0)
      expect(hide.stdout).toContain("WaitFeed news card: hide")
      expect(await readMode()).toBe("hide")

      const show = spawnSync(process.execPath, [BIN, "show"], { encoding: "utf8", env })
      expect(show.status).toBe(0)
      expect(show.stdout).toContain("WaitFeed news card: show")
      expect(await readMode()).toBe("show")

      const toggle = spawnSync(process.execPath, [BIN, "toggle"], { encoding: "utf8", env })
      expect(toggle.status).toBe(0)
      expect(toggle.stdout).toContain("WaitFeed news card: hide")
      expect(await readMode()).toBe("hide")
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe("Removal (full teardown)", () => {
  const spawnRemove = (home: string, ...args: string[]) =>
    spawnSync(process.execPath, [BIN, "remove", ...args], {
      encoding: "utf8",
      // Point os.homedir() at a sandbox for the whole child process:
      // USERPROFILE governs it on Windows, HOME on unix.
      env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, ".codex") },
    })

  it("opencode: register → remove leaves no waitfeed entry; foreign plugins survive", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-rm-oc-"))
    try {
      await writeFile(
        join(dir, "opencode.json"),
        JSON.stringify({ plugins: ["other-plugin"], model: "some-model" }),
        "utf8",
      )
      await registerOpenCodePlugin(dir)
      const mid = JSON.parse(await readFile(join(dir, "opencode.json"), "utf8")) as { plugins: string[] }
      expect(mid.plugins).toContain("waitfeed")

      const res = (await removeOpenCodePlugin(dir)) as { configured: boolean }
      expect(res.configured).toBe(true)
      const after = JSON.parse(await readFile(join(dir, "opencode.json"), "utf8")) as {
        plugins: string[]
        model?: string
      }
      expect(after.plugins).toEqual(["other-plugin"])
      expect(after.model).toBe("some-model")
      expect(JSON.stringify(after)).not.toContain("waitfeed")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("opencode: empty plugins key is dropped (the $schema nicety stays)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-rm-oc2-"))
    try {
      await registerOpenCodePlugin(dir) // writes opencode.jsonc: $schema + plugins: ["waitfeed"]
      const res = (await removeOpenCodePlugin(dir)) as { configured: boolean }
      expect(res.configured).toBe(true)
      const after = JSON.parse(await readFile(join(dir, "opencode.jsonc"), "utf8")) as {
        $schema?: string
        plugins?: string[]
      }
      expect(after.plugins).toBeUndefined()
      expect(Object.keys(after)).toEqual(["$schema"])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("opencode: a config that held nothing but waitfeed is deleted outright", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-rm-oc3-"))
    try {
      await writeFile(join(dir, "opencode.json"), JSON.stringify({ plugins: ["waitfeed"] }), "utf8")
      const res = (await removeOpenCodePlugin(dir)) as { configured: boolean }
      expect(res.configured).toBe(true)
      expect(existsSync(join(dir, "opencode.json"))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("opencode: missing or malformed config is reported, never rewritten", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-rm-oc4-"))
    try {
      const missing = (await removeOpenCodePlugin(dir)) as { configured: boolean }
      expect(missing.configured).toBe(false)

      const badPath = join(dir, "opencode.json")
      await writeFile(badPath, "{ not valid json !!", "utf8")
      const res = (await removeOpenCodePlugin(dir)) as { configured: boolean; unreadable?: boolean }
      expect(res.configured).toBe(false)
      expect(res.unreadable).toBe(true)
      expect(await readFile(badPath, "utf8")).toBe("{ not valid json !!")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("claude: register → remove deletes the hook group, env entry and staged bundles; foreign hooks survive", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-rm-cl-"))
    try {
      await mkdir(join(home, ".claude"), { recursive: true })
      const settingsPath = join(home, ".claude", "settings.json")
      // A hook that does NOT belong to WaitFeed, as a user would have it.
      await writeFile(
        settingsPath,
        JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "node my-own-tool.js" }] }] } }),
        "utf8",
      )

      await registerClaudePlugin(home)
      const mid = JSON.parse(await readFile(settingsPath, "utf8")) as { statusLine?: { command: string }; env?: Record<string, string> }
      expect(mid.statusLine, "no statusLine — the card rides the band").toBeUndefined()
      expect((mid.env ?? {}).CLAUDE_CODE_PLUGIN_DIRS, "the pane env entry was staged").toContain(
        join(home, ".claude", "waitfeed", "claude-mod").replace(/\\/g, "/"),
      )

      const res = (await removeClaudePlugin(home)) as { configured: boolean }
      expect(res.configured).toBe(true)

      const after = JSON.parse(await readFile(settingsPath, "utf8")) as {
        statusLine?: unknown
        hooks?: Record<string, Array<{ hooks?: Array<{ command: string }> }>>
      }
      expect(after.statusLine).toBeUndefined()
      expect(JSON.stringify(after)).not.toContain("waitfeed")
      // The user's own hook group survives intact.
      expect(after.hooks?.Stop?.[0]?.hooks?.[0]?.command).toBe("node my-own-tool.js")
      // Staged bundles are gone.
      expect(existsSync(join(home, ".claude", "waitfeed"))).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("claude: a mixed hook entry keeps only the foreign command", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-rm-cl2-"))
    try {
      const marker = join(home, ".claude", "waitfeed").replace(/\\/g, "/")
      await mkdir(join(home, ".claude"), { recursive: true })
      const settingsPath = join(home, ".claude", "settings.json")
      await writeFile(
        settingsPath,
        JSON.stringify({
          hooks: {
            Stop: [
              {
                hooks: [
                  { type: "command", command: `node ${marker}/dist/scheduler.mjs --idle` },
                  { type: "command", command: "node their-tool.js" },
                ],
              },
            ],
          },
        }),
        "utf8",
      )

      const res = (await removeClaudePlugin(home)) as { configured: boolean }
      expect(res.configured).toBe(true)
      const after = JSON.parse(await readFile(settingsPath, "utf8")) as {
        hooks?: Record<string, Array<{ hooks?: Array<{ command: string }> }>>
      }
      expect(after.hooks?.Stop?.[0]?.hooks?.map((h) => h.command)).toEqual(["node their-tool.js"])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("claude: a legacy statusline variant counts as ours; a foreign statusLine is never touched", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-rm-cl3-"))
    try {
      const marker = join(home, ".claude", "waitfeed").replace(/\\/g, "/")
      await mkdir(join(home, ".claude"), { recursive: true })
      const settingsPath = join(home, ".claude", "settings.json")
      await writeFile(
        settingsPath,
        JSON.stringify({
          statusLine: { type: "command", command: `node ${marker}/dist/statusline.mjs --wf`, refreshInterval: 2 },
        }),
        "utf8",
      )
      const flipped = (await removeClaudePlugin(home)) as { configured: boolean }
      expect(flipped.configured).toBe(true)
      expect(existsSync(settingsPath)).toBe(false) // nothing else was in it

      const original = { statusLine: { type: "command", command: "node my-statusline.js" } }
      await writeFile(settingsPath, JSON.stringify(original), "utf8")
      const foreign = (await removeClaudePlugin(home)) as { configured: boolean }
      expect(foreign.configured).toBe(false)
      expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual(original)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("claude: removal cleans our CLAUDE_CODE_PLUGIN_DIRS entry and keeps foreign plugin dirs", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-rm-cl5-"))
    try {
      await registerClaudePlugin(home)
      const settingsPath = join(home, ".claude", "settings.json")
      const mid = JSON.parse(await readFile(settingsPath, "utf8")) as { env?: Record<string, string> }
      const ours = join(home, ".claude", "waitfeed", "claude-mod").replace(/\\/g, "/")
      const SEP = process.platform === "win32" ? ";" : ":"
      // The drive-letter colon must survive: on Windows the separator is `;`.
      mid.env = { CLAUDE_CODE_PLUGIN_DIRS: "C:/their/tools" + SEP + ours, HOME: "C:/Users/them" }
      await writeFile(settingsPath, JSON.stringify(mid), "utf8")

      const res = (await removeClaudePlugin(home)) as { configured: boolean }
      expect(res.configured, "an env entry of ours counts as configured").toBe(true)
      const after = JSON.parse(await readFile(settingsPath, "utf8")) as { env?: Record<string, string> }
      expect(after.env?.CLAUDE_CODE_PLUGIN_DIRS).toBe("C:/their/tools")
      expect(after.env?.HOME).toBe("C:/Users/them")
      expect(existsSync(join(home, ".claude", "waitfeed", "claude-mod"))).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("claude: a malformed settings.json is reported, never rewritten", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-rm-cl4-"))
    try {
      await mkdir(join(home, ".claude"), { recursive: true })
      const settingsPath = join(home, ".claude", "settings.json")
      await writeFile(settingsPath, "{ broken", "utf8")
      const res = (await removeClaudePlugin(home)) as { configured: boolean; unreadable?: boolean }
      expect(res.configured).toBe(false)
      expect(res.unreadable).toBe(true)
      expect(await readFile(settingsPath, "utf8")).toBe("{ broken")
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("agy: register → remove deletes statusLine and the staged plugin dir", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-rm-agy-"))
    try {
      await registerAgyPlugin(home)
      const settingsPath = join(home, ".gemini", "antigravity-cli", "settings.json")
      expect(existsSync(join(home, ".gemini", "config", "plugins", "waitfeed", "plugin.json"))).toBe(true)

      const res = (await removeAgyPlugin(home)) as { configured: boolean }
      expect(res.configured).toBe(true)
      expect(existsSync(join(home, ".gemini", "config", "plugins", "waitfeed"))).toBe(false)
      // settings.json held only the statusLine → deleted outright (empty husk)
      expect(existsSync(settingsPath)).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("agy: a foreign statusLine is never touched", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-rm-agy2-"))
    try {
      await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true })
      const settingsPath = join(home, ".gemini", "antigravity-cli", "settings.json")
      const original = { statusLine: { type: "command", command: "node my-statusline.js" }, theme: "dark" }
      await writeFile(settingsPath, JSON.stringify(original), "utf8")

      const res = (await removeAgyPlugin(home)) as { configured: boolean }
      expect(res.configured).toBe(false)
      expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual(original)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("removeWaitFeedData deletes the shared data dir and is idempotent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-rm-data-"))
    try {
      await saveWaitFeedUserConfig({ hn: true }, dir)
      expect(existsSync(join(dir, "config.json"))).toBe(true)

      const res = (await removeWaitFeedData(dir)) as { removed: boolean }
      expect(res.removed).toBe(true)
      expect(existsSync(dir)).toBe(false)

      const again = (await removeWaitFeedData(dir)) as { removed: boolean }
      expect(again.removed).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("CLI remove reports per-host results against a faked home (E2E)", () => {
    const home = mkdtempSync(join(tmpdir(), "wf-rm-e2e-"))
    try {
      const res = spawnRemove(home)
      expect(res.status).toBe(0)
      expect(res.stdout).toContain("OpenCode: not configured")
      expect(res.stdout).toContain("Google Antigravity (AGY): not configured")
      expect(res.stdout).toContain("Claude Code: not configured")
      expect(res.stdout).toContain("No data folder")
      expect(res.stdout).toContain("WaitFeed fully removed")
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it("removes Codex with --keep-data without deleting shared preferences", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-keep-"))
    try {
      const cfg = await saveWaitFeedUserConfig({ hn: true }, join(home, ".config", "waitfeed"))
      await registerCodex(join(home, ".codex"))
      expect(spawnRemove(home, "--keep-data").status).toBe(0)
      expect(existsSync(join(home, ".codex", "waitfeed"))).toBe(false)
      expect(existsSync(cfg)).toBe(true)
    } finally { await rm(home, { recursive: true, force: true }) }
  })

  it("full round-trip: register everything → CLI remove leaves zero waitfeed traces", async () => {
    const home = await mkdtemp(join(tmpdir(), "wf-roundtrip-"))
    try {
      const dataDir = join(home, ".config", "waitfeed")
      await saveWaitFeedUserConfig({ hn: true, devto: true, github: true, reddit: true }, dataDir)
      await registerOpenCodePlugin(join(home, ".config", "opencode"))
      await registerAgyPlugin(home)
      await registerClaudePlugin(home)
      await registerCodex(join(home, ".codex"))

      const res = spawnRemove(home)
      expect(res.status).toBe(0)
      expect(res.stdout).toContain("OpenCode: integration removed")
      expect(res.stdout).toContain("Google Antigravity (AGY): integration removed")
      expect(res.stdout).toContain("Claude Code: integration removed")
      expect(res.stdout).toContain("Codex CLI: integration removed")

      expect(existsSync(dataDir)).toBe(false)
      expect(existsSync(join(home, ".claude", "waitfeed"))).toBe(false)
      expect(existsSync(join(home, ".gemini", "config", "plugins", "waitfeed"))).toBe(false)

      // And not a single leftover file under the faked home mentions waitfeed.
      const walk = (dir: string): string[] =>
        existsSync(dir)
          ? readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
              e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
            )
          : []
      const files = walk(home)
      expect(files.length).toBeGreaterThan(0) // sanity: the scan actually looked
      for (const file of files) {
        const text = await readFile(file, "utf8").catch(() => "")
        expect(text.toLowerCase()).not.toContain("waitfeed")
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe("Next steps box geometry", () => {
  const visibleWidth = (line: string) => line.replace(/\x1B\[[0-9;]*m/g, "").length
  const allHosts = { opencode: true, claude: true, agy: true, codex: true }

  it("gives every line the same width so the right border never drifts", () => {
    for (const columns of [80, 60, 40]) {
      const lines = renderNextSteps(allHosts, { columns })
      const widths = new Set(lines.map(visibleWidth))
      expect(widths.size, `columns=${columns}`).toBe(1)
      expect(Math.max(...widths), `columns=${columns}`).toBeLessThanOrEqual(columns)
    }
  })

  it("wraps starter copy instead of letting it spill past the border", () => {
    const lines = renderNextSteps(allHosts, { columns: 50 })
    for (const line of lines) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(50)
    }
    // A wrapped body row is still a boxed row: both strokes stay in place.
    for (const line of lines.slice(1, -1)) {
      const plain = line.replace(/\x1B\[[0-9;]*m/g, "").trim()
      expect(plain.startsWith("│")).toBe(true)
      expect(plain.endsWith("│")).toBe(true)
    }
  })

  it("leaves breathing room between the copy and the right border", () => {
    for (const line of renderNextSteps(allHosts).slice(1, -1)) {
      const plain = line.replace(/\x1B\[[0-9;]*m/g, "")
      expect(plain, `row: ${plain}`).toMatch(/ {2}│$/)
    }
  })

  it("shows only the hosts the user configured", () => {
    const text = renderNextSteps({ opencode: true }).join("\n")
    expect(text).toContain("opencode")
    expect(text).toContain("/feed")
    expect(text).not.toContain("claude")
    expect(text).not.toContain("agy")
  })

  it("stays scannable: one row per host, not a paragraph", () => {
    const text = renderNextSteps(allHosts).join("\n")
    expect(renderNextSteps(allHosts).length).toBeLessThanOrEqual(7)
    // Both status line hosts show the same switch.
    expect(text).not.toContain("Any shell")
    expect(text).not.toContain("Ctrl+Click")
    expect(text).not.toContain("2.1.295")
    expect(text).toContain("agy      · statusline · npx waitfeed show/hide/toggle")
    expect(text).toContain("codex    · statusline · npx waitfeed show/hide/toggle")
    expect(renderNextSteps({ codex: true }).join("\n").match(/npx waitfeed show\/hide\/toggle/g)).toHaveLength(1)
  })

  it("still points somewhere useful when no host is configured", () => {
    expect(renderNextSteps({}).join("\n")).toContain("npx waitfeed init")
  })
})

describe("TUI physical row calculations", () => {
  it("counts physical rows without off-by-one errors", () => {
    const lines = [
      "  (Use ↑/↓ to navigate • Space to toggle • Enter to confirm)",
      "  │",
      "  ▸ [●] OpenCode             (Prompt-line card & /feed reader)",
      "    [●] Google Antigravity   (Statusline hook & dwell-clock)",
      "    [ ] Claude Code          (Wait-state hook · v1.2)",
    ]
    expect(countLinesRows(lines)).toBe(5)
  })

  it("ignores ANSI escape codes when computing row wrapping", () => {
    const plain = ["Short line"]
    const ansi = ["\x1B[1m\x1B[38;5;208mShort line\x1B[0m"]
    expect(countLinesRows(plain)).toBe(1)
    expect(countLinesRows(ansi)).toBe(1)
  })
})

describe("ASCII banner colors (pure grey theme)", () => {
  it("renders 24-bit banner with exact grey gradient and outlines, with zero orange or brown", () => {
    const banner = renderBanner({ isTTY: true, env: { COLORTERM: "truecolor" } })
    const lines = banner.split("\n")

    // 5 letter horizontal bands (rows 0 to 4)
    expect(lines[0]).toContain("\x1b[38;2;145;145;145m") // #919191
    expect(lines[1]).toContain("\x1b[38;2;123;123;123m") // #7B7B7B
    expect(lines[2]).toContain("\x1b[38;2;101;101;101m") // #656565
    expect(lines[3]).toContain("\x1b[38;2;79;79;79m")     // #4F4F4F
    expect(lines[4]).toContain("\x1b[38;2;58;58;58m")     // #3A3A3A

    // Outline / shadow bands (rows 0 to 5)
    expect(lines[0]).toContain("\x1b[38;2;89;89;89m")     // #595959 (matches original #665740 outline brightness)
    expect(lines[1]).toContain("\x1b[38;2;106;106;106m")  // #6A6A6A
    expect(lines[2]).toContain("\x1b[38;2;75;75;75m")     // #4B4B4B
    expect(lines[3]).toContain("\x1b[38;2;56;56;56m")     // #383838
    expect(lines[4]).toContain("\x1b[38;2;51;51;51m")     // #333333
    expect(lines[5]).toContain("\x1b[38;2;46;46;46m")     // #2E2E2E

    // Ensure no legacy orange or brown color escapes exist in the banner
    const orangeBrownPatterns = [
      "255;217;160",
      "255;185;108",
      "255;154;57",
      "243;126;27",
      "220;103;18",
      "102;87;64",
      "102;74;43",
      "102;62;23",
      "97;50;11",
      "88;41;7",
      "78;32;4",
      "255;138;31",
      "196;80;10",
    ]
    for (const pattern of orangeBrownPatterns) {
      expect(banner).not.toContain(pattern)
    }
  })

  it("renders 256-color fallback using nearest grey codes", () => {
    const banner = renderBanner({ isTTY: true, env: { COLORTERM: "" } })
    const lines = banner.split("\n")

    // Letters 256-color codes
    expect(lines[0]).toContain("\x1b[38;5;246m")
    expect(lines[1]).toContain("\x1b[38;5;243m")
    expect(lines[2]).toContain("\x1b[38;5;241m")
    expect(lines[3]).toContain("\x1b[38;5;239m")
    expect(lines[4]).toContain("\x1b[38;5;237m")

    // Outline 256-color codes
    expect(lines[0]).toContain("\x1b[38;5;240m")
    expect(lines[1]).toContain("\x1b[38;5;242m")
    expect(lines[2]).toContain("\x1b[38;5;239m")
    expect(lines[3]).toContain("\x1b[38;5;237m")
    expect(lines[4]).toContain("\x1b[38;5;236m")
    expect(lines[5]).toContain("\x1b[38;5;236m")
    expect(banner).not.toContain("\x1b[38;5;208m")
  })

  it("respects NO_COLOR with unstyled text", () => {
    const banner = renderBanner({ isTTY: true, env: { NO_COLOR: "1" } })
    expect(banner).not.toContain("\x1b[")
    expect(banner).toContain("██╗")
    expect(banner).toContain("News on your screen while your AI agent works")
  })

  it("renders narrow terminal banner with pure grey text", () => {
    const narrow24 = renderBanner({ version: "1.3.0", isTTY: true, columns: 40, env: { COLORTERM: "truecolor" } })
    expect(narrow24).toBe("\x1b[38;2;101;101;101mWAITFEED\x1b[0m  ·  v1.3.0")

    const narrow256 = renderBanner({ version: "1.3.0", isTTY: true, columns: 40, env: { COLORTERM: "" } })
    expect(narrow256).toBe("\x1b[38;5;241mWAITFEED\x1b[0m  ·  v1.3.0")
  })
})

