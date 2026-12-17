import { spawn } from "node:child_process"
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { text } from "node:stream/consumers"
import { expect, it } from "vitest"
import { stopDaemon } from "../packages/waitfeed/core/daemon-client"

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
