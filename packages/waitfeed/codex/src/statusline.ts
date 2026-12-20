// Codex reads a JSON UI tree over stdio MCP. No terminal writes or key handling.
import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { createInterface } from "node:readline"
import { getHostNewsMode, loadConfig } from "../../core/config"
import { requestFeed } from "../../core/daemon-client"
import { MUTED, badgeColor, formatMeta, isContextDuplicate, linkLabel, truncateSentence, visibleStory, type FeedItem } from "../../core/ticker"

const uri = "ui://waitfeed/footer"
const resource = { name: "footer", uri, mimeType: "application/json" }
const tool = {
  name: "waitfeed_statusline", title: "WaitFeed",
  description: "Show WaitFeed headlines in the Codex footer while working.",
  inputSchema: { type: "object", properties: {} },
  _meta: { "openai/ui": { entrypoints: [{ type: "statusline", resourceUri: uri }] } },
}
const index = process.argv.indexOf("--data-dir")
const dir = (index >= 0 && process.argv[index + 1]) || join(homedir(), ".config", "waitfeed")
const client = { host: "codex" as const, id: randomUUID() }
let current: FeedItem | null = null
let active = false
let nextCheck = 0

interface Snapshot {
  config?: { statusline_items?: string[] }
  thread?: {
    agent?: { state?: string }
    model?: { display_name?: string; reasoning_level?: string; provider?: string }
    workspace?: { cwd?: string }
    usage?: { context?: { used_percentage?: number } }
  }
}

// Selecting a provider replaces the built-in footer. Keep common requested
// fields when the host supplies them, including while the ticker is quiet.
function status(state: Snapshot) {
  const t = state.thread
  const model = t?.model
  const used = t?.usage?.context?.used_percentage
  const fields: Record<string, string | undefined> = {
    model: model?.display_name,
    "model-with-reasoning": [model?.display_name, model?.reasoning_level].filter(Boolean).join(" "),
    reasoning: model?.reasoning_level,
    provider: model?.provider,
    "project-name": t?.workspace?.cwd && basename(t.workspace.cwd),
    "current-dir": t?.workspace?.cwd,
    "run-state": t?.agent?.state,
    "context-used": typeof used === "number" ? Math.round(used) + "% used" : undefined,
    "context-remaining": typeof used === "number" ? Math.round(100 - used) + "% left" : undefined,
  }
  const items = state.config?.statusline_items
  return Array.isArray(items) ? items.map(key => fields[key]).filter(Boolean).join(" · ") : ""
}

const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 1000)

// Codex omits the viewport from MCP snapshots. Use the shell width when
// available, allowing two columns on each side and three for indentation.
const columns = Number(process.env.COLUMNS)
const descriptionWidth = (Number.isInteger(columns) && columns > 8 ? columns : 80) - 4 - 3

async function render(state: Snapshot) {
  const run = state.thread?.agent?.state
  const cfg = run === "working" || run === "thinking" ? await loadConfig(dir) : null
  const busy = cfg !== null && getHostNewsMode(cfg, "codex") !== "hide"
  // A disabled source should give way on this redraw, even mid-card.
  if (busy && current && !visibleStory(current, cfg)) {
    current = null
    nextCheck = 0
  }
  if (busy !== active || (busy && Date.now() >= nextCheck)) {
    active = busy
    if (!active) current = null
    nextCheck = Date.now() + 5000
    try {
      const reply = await requestFeed(dir, { ...client, state: busy ? "working" : "idle" })
      if (busy) current = reply.current
      if (busy && !current) nextCheck = Date.now() + 1000
      if (reply.nextAt) nextCheck = Math.min(nextCheck, reply.nextAt)
    } catch { /* Keep the last headline until the daemon recovers. */ }
  }
  const children = []
  const card = busy && current ? visibleStory(current, cfg) : undefined
  if (card) {
    const { source, title, score, time, context, url } = card
    const badge = { type: "text", props: { color: badgeColor(source) }, children: ["▍ [" + clean(source) + "]"] }
    const heading = { type: "text", children: [badge, " " + clean(title)] }
    const meta = formatMeta(score, time)
    children.push({
      type: "row", props: { gap: 1, justify: "between", wrap: "wrap", rowGap: 0 },
      children: [heading, meta ? { type: "text", props: { color: MUTED }, children: [meta] } : null],
    })
    // Leave room for the link in Codex's height-limited footer.
    const muted = { color: MUTED, preserveWhitespace: true, maxLines: 1 }
    if (context && !isContextDuplicate(title, context)) {
      children.push({ type: "text", props: muted, children: ["   " + truncateSentence(clean(context), descriptionWidth)] })
    }
    const href = URL.parse(url)
    if (href && /^https?:$/.test(href.protocol) && href.href.length <= 4096) {
      const link = { type: "link", props: { href: href.href }, children: [clean(linkLabel(url, 48))] }
      children.push({ type: "text", props: muted, children: ["   > ", link] })
    }
  }
  const line = status(state)
  if (line) children.push({ type: "text", props: { maxLines: 1 }, children: [clean(line)] })
  return children.length ? { type: "col", props: { gap: 0 }, children } : null
}

interface Params {
  uri?: string
  name?: string
  _meta?: { "com.openai/codex-statusline-state"?: Snapshot }
}

async function respond(method: string, params: Params) {
  switch (method) {
    case "initialize":
      return { protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "waitfeed", version: "1.0" } }
    case "ping": return {}
    case "tools/list": return { tools: [tool] }
    case "tools/call":
      if (params.name !== tool.name) throw new Error()
      return { content: [{ type: "text", text: "WaitFeed statusline resource: " + uri }] }
    case "resources/list": return { resources: [resource] }
    case "resources/templates/list": return { resourceTemplates: [] }
    case "resources/read": {
      if (params.uri !== uri) throw new Error()
      const tree = await render(params._meta?.["com.openai/codex-statusline-state"] ?? {})
      return { contents: [{ uri, mimeType: resource.mimeType, text: JSON.stringify(tree) }] }
    }
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const reply: { jsonrpc: string; id: string | number | null; result?: unknown; error?: unknown } =
    { jsonrpc: "2.0", id: null }
  try {
    const request = JSON.parse(line)
    if (typeof request?.method !== "string") reply.error = { code: -32600, message: "Invalid request" }
    else {
      if (!("id" in request)) continue
      reply.id = request.id
      reply.result = await respond(request.method, request.params ?? {})
      if (!reply.result) reply.error = { code: -32601, message: "Method not found" }
    }
  } catch (err) {
    reply.error = err instanceof SyntaxError ? { code: -32700, message: "Parse error" }
      : { code: -32602, message: "Invalid parameters" }
  }
  process.stdout.write(JSON.stringify(reply) + "\n")
}
if (active) await requestFeed(dir, { ...client, state: "closed" }).catch(() => {})
