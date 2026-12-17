import { existsSync } from "node:fs"
import { copyFile, mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { parse } from "smol-toml"

const codexHome = () => process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(homedir(), ".codex")
const provider = { server: "waitfeed", tool: "waitfeed_statusline" }
const flag = "tui_extensions_statusline"

export function detectCodex(binary = false) {
  return { installed: binary || existsSync(codexHome()), binary }
}

async function config(dir) {
  const path = join(dir, "config.toml")
  const source = existsSync(path) ? await readFile(path, "utf8") : ""
  const data = parse(source)
  const nl = source.includes("\r\n") ? "\r\n" : "\n"
  let text = source

  // Preserve comments, credentials and unrelated tables byte for byte.
  function insert(table, key, value, literal) {
    data[table] ??= {}
    data[table][key] = value
    const header = new RegExp("^\\s*\\[" + table + "\\][ \\t]*(?:#[^\\r\\n]*)?\\r?$", "m")
    const row = key + " = " + literal + " # waitfeed"
    if (header.test(text)) text = text.replace(header, line => line.replace(/\r$/, "") + nl + row + (line.endsWith("\r") ? "\r" : ""))
    else append("[" + table + "] # waitfeed" + nl + row)
  }

  function append(block) {
    if (text && !text.endsWith("\n")) text += nl
    text += block + nl
  }

  async function save(next = text) {
    if (!isDeepStrictEqual(parse(next), data, true)) throw new Error("Unsupported Codex config layout. Config left unchanged.")
    if (source === next) return
    const tmp = path + "." + randomUUID() + ".tmp"
    try {
      await writeFile(tmp, next, { mode: 0o600, flag: "wx" })
      if (existsSync(path) && await readFile(path, "utf8") !== source) throw new Error("Codex settings changed during setup.")
      await rename(tmp, path)
    } finally { await rm(tmp, { force: true }) }
  }
  return { path, data, source, nl, insert, append, save }
}

export async function registerCodex(dir = codexHome()) {
  const cfg = await config(dir)
  const target = join(dir, "waitfeed")
  const script = join(target, "statusline.mjs")
  const server = cfg.data.mcp_servers?.waitfeed
  if (server && (server.command !== "node" || !isDeepStrictEqual(server.args, [script]))) {
    throw new Error("Another Codex MCP server uses the name waitfeed.")
  }
  if (!server) {
    cfg.data.mcp_servers ??= {}
    cfg.data.mcp_servers.waitfeed = { command: "node", args: [script] }
    cfg.append(['[mcp_servers.waitfeed]', 'command = "node"', 'args = ' + JSON.stringify([script])].join(cfg.nl))
  }
  if (cfg.data.features?.[flag] === undefined) cfg.insert("features", flag, true, "true")
  if (cfg.data.tui?.status_line_provider === undefined) {
    cfg.insert("tui", "status_line_provider", provider, '{ server = "waitfeed", tool = "waitfeed_statusline" }')
  }
  await mkdir(target, { recursive: true })
  await copyFile(new URL("./dist/scheduler.mjs", import.meta.url), join(target, "scheduler.mjs"))
  await copyFile(new URL("./dist/statusline.mjs", import.meta.url), script)
  await cfg.save()
  return { configured: true, selected: isDeepStrictEqual(cfg.data.tui.status_line_provider, provider, true),
    serverDisabled: server?.enabled === false,
    enabled: server?.enabled !== false && cfg.data.features[flag] === true, path: cfg.path }
}

export async function removeCodex(dir = codexHome()) {
  const path = join(dir, "config.toml")
  const target = join(dir, "waitfeed")
  const script = join(target, "statusline.mjs")
  try {
    const cfg = await config(dir)
    const server = cfg.data.mcp_servers?.waitfeed
    if (server?.command !== "node" || !isDeepStrictEqual(server.args, [script])) return { configured: false }
    delete cfg.data.mcp_servers.waitfeed
    if (!Object.keys(cfg.data.mcp_servers).length && !/^\[mcp_servers\]/m.test(cfg.source)) delete cfg.data.mcp_servers
    // Codex may add settings such as enabled=false or reorder the server keys.
    // save() reparses the result and refuses any unrelated config changes.
    let next = cfg.source.replace(/^[ \t]*\[mcp_servers\.waitfeed\][^\r\n]*\r?\n(?:[ \t]*[\w-]+[ \t]*=[^\r\n]*\r?\n?)*/m, "")
    for (const [section, key, value] of [["features", flag, true], ["tui", "status_line_provider", provider]]) {
      if (!isDeepStrictEqual(cfg.data[section]?.[key], value, true)) continue
      const row = new RegExp("^" + key + " = [^\\r\\n]*" + (section === "features" ? "# waitfeed" : "") + "\\r?\\n?", "m")
      if (!row.test(next)) continue
      next = next.replace(row, "")
      delete cfg.data[section][key]
      const marker = "[" + section + "] # waitfeed" + cfg.nl
      if (!Object.keys(cfg.data[section]).length && next.includes(marker)) {
        next = next.replace(marker, "")
        delete cfg.data[section]
      }
    }
    await cfg.save(next)
    for (const file of [script, join(target, "scheduler.mjs")]) await rm(file, { force: true })
    await rmdir(target).catch(() => {})
    return { configured: true, path }
  } catch { return { configured: false, unreadable: true, path } }
}
