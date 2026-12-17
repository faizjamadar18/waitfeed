// The server warms the shared cache once. Rotation and refills belong to the daemon.
import type { Plugin } from "@opencode/plugin"
import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { requestFeed } from "../core/daemon-client"
import { makeProbeLog } from "../core/pipeline"

export default {
  id: "waitfeed",
  async setup() {
    const dir = join(homedir(), ".config", "waitfeed")
    const log = makeProbeLog(dir)
    void log(`SETUP START pid=${process.pid}`)
    void requestFeed(dir, { host: "opencode", id: randomUUID(), state: "refresh" })
      .catch(err => log(`daemon unavailable: ${String(err)}`))
  },
} satisfies Plugin.Plugin
