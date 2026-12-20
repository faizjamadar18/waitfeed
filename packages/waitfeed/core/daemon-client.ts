import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { createConnection } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { HostId } from "./config"
import type { FeedItem } from "./types"

export interface SessionUpdate {
  host: HostId
  id: string
  state: "working" | "idle" | "closed" | "refresh"
}

export interface Playback {
  current: FeedItem | null
  nextAt: number | null
  pid: number
}

export function endpoint(dir: string): string {
  if (process.platform !== "win32") return join(dir, "daemon.sock")
  return "\\\\.\\pipe\\waitfeed-" + createHash("sha256").update(dir.toLowerCase()).digest("hex").slice(0, 32)
}

// One short request per status change. A broken daemon must never hold up a host.
function exchange(dir: string, update: SessionUpdate | { state: "stop" }): Promise<Playback> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint(dir))
    let data = ""
    socket.setEncoding("utf8")
    socket.setTimeout(650, () => socket.destroy(new Error("WaitFeed timed out")))
    socket.on("error", reject)
    socket.on("connect", () => socket.write(JSON.stringify(update) + "\n"))
    socket.on("data", chunk => { data += chunk })
    socket.on("end", () => {
      try { resolve(JSON.parse(data)) } catch (err) { reject(err) }
    })
  })
}

export async function stopDaemon(dir: string) {
  try {
    await exchange(dir, { state: "stop" })
  } catch (err) {
    // A missing daemon is already stopped. Other failures must block an
    // upgrade so a live writer cannot race the database migration.
    const code = (err as NodeJS.ErrnoException).code
    if (code !== "ENOENT" && code !== "ECONNREFUSED") throw err
  }
}

export async function requestFeed(dir: string, update: SessionUpdate): Promise<Playback> {
  try { return await exchange(dir, update) }
  catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== "ENOENT" && code !== "ECONNREFUSED") throw err
    if (update.state === "closed" || update.state === "idle") throw err
  }
  // In a staged bundle the scheduler is a sibling. OpenCode loads this
  // module directly from core/ and must launch Node even when running Bun.
  const entry = fileURLToPath(new URL(import.meta.url.endsWith(".mjs")
    ? "./scheduler.mjs" : "../claude/dist/scheduler.mjs", import.meta.url))
  const child = spawn(process.versions.bun ? "node" : process.execPath, [entry, "--daemon", "--data-dir", dir],
    { detached: true, stdio: "ignore", windowsHide: true })
  let failure: Error | undefined
  child.once("error", err => { failure = err })
  child.unref()
  const deadline = Date.now() + 1200
  do {
    await new Promise(resolve => setTimeout(resolve, 60))
    if (failure) throw failure
    try { return await exchange(dir, update) }
    catch (err) {
      if (!["ENOENT", "ECONNREFUSED"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err
    }
  } while (Date.now() < deadline)
  throw new Error("WaitFeed daemon did not start")
}
