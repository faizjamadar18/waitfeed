import { createConnection, createServer } from "node:net"
import { existsSync, mkdirSync, statSync, unlinkSync } from "node:fs"
import { endpoint, type SessionUpdate } from "./daemon-client"
import { getHostNewsMode, HOST_IDS, loadConfig } from "./config"
import { createPoller } from "./poller"
import { createBackendPoller } from "./backend-poller"
import { publishSnapshots, rotate, useLocalFeed } from "./storage"

// Only working clients need a lease. Antigravity sends status changes rather
// than heartbeats, so give a quiet task extra time before pausing.
export async function runDaemon(dir: string, log: (line: string) => void): Promise<void> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = endpoint(dir)
  const sessions = new Map<string, { host: SessionUpdate["host"]; expires: number }>()
  let lastContact = Date.now()
  let lastCheck = 0
  const poller = createPoller(dir, () => schedule(), Date.now, log)
  const backend = createBackendPoller(dir, () => schedule(), log)
  let backendMode: boolean | undefined
  let timer: ReturnType<typeof setTimeout>
  const update = async (message?: SessionUpdate) => {
    const cfg = await loadConfig(dir)
    const now = Date.now()
    if (message) {
      lastContact = now
      const key = message.host + ":" + message.id
      if (message.state === "working") {
        sessions.set(key, { host: message.host, expires: now + (message.host === "agy" ? 60000 : 30000) })
      } else if (message.state !== "refresh") sessions.delete(key)
    }
    for (const [key, session] of sessions) if (session.expires <= now) sessions.delete(key)
    const live = [...sessions.values()]
    if (!existsSync(dir) || (!live.length && !poller.busy && now - lastContact >= 45000)) {
      server.close()
      return
    }
    const working = live.some(s => getHostNewsMode(cfg, s.host) !== "hide")
    if (backendMode !== !!cfg.backend) {
      backendMode = !!cfg.backend
      if (!backendMode) {
        backend.pause()
        useLocalFeed(dir)
      }
      // Keep the saved headline, but never bill downtime to its timer.
      rotate(dir, cfg, false, now)
      publishSnapshots(dir, cfg)
      lastCheck = 0
    }
    if (!backendMode && !backend.busy && (working || message?.state === "refresh") && now - lastCheck >= 30000) {
      lastCheck = now
      void poller.check(cfg).catch(err => log("refresh: " + String(err))).finally(() => {
        if (server.listening && (backendMode || !sessions.size)) schedule()
      })
    }
    // Finish an already-started local check before switching download paths.
    const state = backendMode && !poller.busy ? backend.update(cfg, working) : rotate(dir, cfg, working, now)
    const checkAt = backendMode ? (backend.retryAt > now ? backend.retryAt : Infinity) : lastCheck + 30000
    clearTimeout(timer)
    const wake = Math.min(state.nextAt ?? now + 30000, ...live.map(s => s.expires), now + 30000,
      working && !backend.busy ? checkAt : Infinity, !live.length && !poller.busy ? lastContact + 45000 : Infinity)
    timer = setTimeout(() => schedule(), Math.max(1, wake - now))
    return { ...state, pid: process.pid }
  }

  // Serialize activity changes, never the provider downloads.
  let pending = Promise.resolve()
  function schedule(message?: SessionUpdate, reply?: (json: string) => void) {
    pending = pending.then(async () => {
      if (!server.listening) return
      const result = await update(message)
      if (result) reply?.(JSON.stringify(result))
    }).catch(err => {
      log("daemon: " + String(err))
      reply?.("")
      clearTimeout(timer)
      timer = setTimeout(() => schedule(), 3000)
    })
  }

  const server = createServer(socket => {
    socket.on("error", () => socket.destroy())
    socket.setTimeout(2500, () => socket.destroy())
    socket.setEncoding("utf8")
    let input = ""
    socket.on("data", chunk => {
      input += chunk
      if (input.length > 4096) return socket.destroy()
      if (!input.includes("\n")) return
      socket.pause()
      try {
        const msg = JSON.parse(input)
        if (msg.state === "stop") {
          socket.end("{}")
          server.close()
          return
        }
        if (!HOST_IDS.includes(msg.host) || typeof msg.id !== "string" || !msg.id ||
          !["working", "idle", "closed", "refresh"].includes(msg.state)) return socket.destroy()
        schedule(msg, json => socket.end(json))
      } catch { socket.destroy() }
    })
  })

  // Binding the local pipe elects a single manager even on simultaneous starts.
  await new Promise<void>((resolve, reject) => {
    server.once("close", () => {
      backend.pause()
      clearTimeout(timer)
      resolve()
    })
    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "EADDRINUSE") return reject(err)
      if (process.platform === "win32") return resolve()
      // A Unix socket may survive a crash. Only reclaim a refused socket.
      const stale = statSync(path, { throwIfNoEntry: false })
      if (!stale?.isSocket()) return resolve()
      const probe = createConnection(path)
      probe.on("connect", () => { probe.destroy(); resolve() })
      probe.on("error", error => {
        if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED") return resolve()
        try {
          if (statSync(path).ino !== stale.ino) return resolve()
          unlinkSync(path)
          server.listen(path)
        } catch { resolve() }
      })
    })
    server.once("listening", () => {
      timer = setTimeout(() => schedule(), 45000)
    })
    server.listen(path)
  })
}
