import { spawn } from "node:child_process"
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { text } from "node:stream/consumers"
import { expect, it } from "vitest"
import { stopDaemon } from "../packages/waitfeed/core/daemon-client"
import { normalizeConfig, saveConfig } from "../packages/waitfeed/core/config"
import { saveBackend } from "../packages/waitfeed/core/storage"

it("Codex follows backend source changes and hiding during a single turn", { timeout: 15000 }, async () => {
  const bundle = join(import.meta.dirname, "../packages/waitfeed/codex/dist/statusline.mjs")
  const dir = await mkdtemp(join(tmpdir(), "waitfeed-codex-"))
  const child = spawn(process.execPath, [bundle, "--data-dir", dir], {
    timeout: 12000, env: { ...process.env, COLUMNS: "80" },
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function render(state: string) {
    const snapshot = { thread: { agent: { state } } }
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "resources/read", params: {
      uri: "ui://waitfeed/footer", _meta: { "com.openai/codex-statusline-state": snapshot },
    } }) + "\n")
    const line = await lines.next()
    if (line.done) throw new Error("Codex footer exited before replying")
    const response = JSON.parse(line.value)
    return response.result.contents[0].text
  }
  try {
    const cfg = normalizeConfig({ backend: true, sources: { github: false, reddit: false } })
    await saveConfig(cfg, dir)
    const now = Date.now()
    const stories = Array.from({ length: 5 }, (_, i) => ({
      serverId: i + 1, item: { id: "news-" + i, source: i ? "DEV" : "HN", title: "Story " + (i + 1),
        context: i ? "Long description ".repeat(8) : "First sentence. Second sentence. " + "Extra detail ".repeat(8),
        time: now, url: "https://example.org/" + (i + 1) },
    }))
    saveBackend(dir, stories, "HN,DEV", now)
    const first = await render("working")
    expect(first).toContain("Story 1")
    expect(JSON.parse(first).children[1].children).toEqual(["   First sentence. Second sentence."])
    cfg.sources.hn = false
    saveBackend(dir, stories.slice(1), "DEV", now)
    await saveConfig(cfg, dir)
    const next = await render("thinking")
    expect(next).toContain("Story 2")
    expect(JSON.parse(next).children[1].children).toEqual(["   " + "Long description ".repeat(4) + "Long…"])
    expect(next).toContain("https://example.org/2")
    await saveConfig({ ...cfg, newsModes: { codex: "hide" } }, dir)
    expect(await render("working")).toBe("null")
    await saveConfig(cfg, dir)
    expect(await render("working")).toContain("Story 2")
    expect(await render("waiting")).toBe("null")
  } finally {
    child.stdin.end()
    await stopDaemon(dir)
    await rm(dir, { recursive: true, force: true })
  }
})

it("Codex discovers the footer, shows the shared story during work and clears it while waiting", async () => {
  const pkg = join(import.meta.dirname, "../packages/waitfeed")
  const dir = await mkdtemp(join(tmpdir(), "waitfeed-codex-"))
  const uri = "ui://waitfeed/footer"
  try {
    await copyFile(join(pkg, "codex/dist/scheduler.mjs"), join(dir, "scheduler.mjs"))
    await copyFile(join(pkg, "codex/dist/statusline.mjs"), join(dir, "statusline.mjs"))
    await writeFile(join(dir, "cache.json"), JSON.stringify({
      fetchedAt: Date.now(),
      items: [{ id: "x", source: "HN", title: "Shared article", context: "A brief summary.", score: 42,
        url: "https://example.org/news" }],
    }))
    const child = spawn(process.execPath, [join(dir, "statusline.mjs"), "--data-dir", dir], { timeout: 4000 })
    const output = text(child.stdout)
    const read = (state: string) => ({
      method: "resources/read", params: { uri, _meta: { "com.openai/codex-statusline-state": {
        config: { statusline_items: ["model"] }, thread: { agent: { state }, model: { display_name: "my-model" } },
      } } },
    })
    const messages = [{ method: "initialize" }, { method: "tools/list" }, read("ready"), read("working"),
      read("thinking"), read("waiting"), { method: "notifications/initialized" }]
    child.stdin.end(messages.map((message, id) =>
      JSON.stringify({ jsonrpc: "2.0", id: id === 6 ? undefined : id, ...message })).join("\n") + "\n")
    const results = (await output).trim().split("\n").map(line => JSON.parse(line).result)
    expect(results).toHaveLength(6)
    expect(results[0].serverInfo.name).toBe("waitfeed")
    expect(results[1].tools[0].name).toBe("waitfeed_statusline")
    expect(results[1].tools[0]._meta["openai/ui"].entrypoints).toEqual([{ type: "statusline", resourceUri: uri }])
    for (const i of [2, 5]) {
      expect(results[i].contents[0].text).toContain("my-model")
      expect(results[i].contents[0].text).not.toContain("Shared article")
    }
    for (const i of [3, 4]) {
      const story = results[i].contents[0].text
      const [header, description, origin] = JSON.parse(story).children
      expect(header).toMatchObject({ type: "row", props: { justify: "between" } })
      expect(header.children[0].children).toMatchObject([
        { type: "text", props: { color: "#ff6600" }, children: ["▍ [HN]"] },
        " Shared article",
      ])
      expect(header.children[1]).toMatchObject({ props: { color: "#7d8590" }, children: ["▲ 42"] })
      expect(description).toMatchObject({
        props: { color: "#7d8590", preserveWhitespace: true, maxLines: 1 }, children: ["   A brief summary."],
      })
      expect(origin).toMatchObject({ props: { color: "#7d8590" }, children: [
        "   > ", { type: "link", props: { href: "https://example.org/news" } },
      ] })
    }
  } finally {
    await stopDaemon(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
