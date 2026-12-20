// Each staged scheduler can launch the same daemon. No separate install.
import { join } from "node:path"
import { text } from "node:stream/consumers"
import type { HostId } from "./config"
import { makeProbeLog } from "./pipeline"
import { requestFeed, stopDaemon } from "./daemon-client"
import { runDaemon } from "./daemon"
import { loadConfig } from "./config"
import { publishSnapshots } from "./storage"
import { saveReaderState } from "./reader-state"

async function scheduler(host: HostId, home: string) {
  const args = process.argv.slice(2)
  const index = args.indexOf("--data-dir")
  const dir = (index >= 0 && args[index + 1]) || join(home, ".config", "waitfeed")
  if (index >= 0) args.splice(index, 2)
  if (args.includes("--stop")) return stopDaemon(dir)
  if (args.includes("--upgrade")) {
    await stopDaemon(dir)
    publishSnapshots(dir, await loadConfig(dir))
    return
  }
  if (args.includes("--session")) {
    const result = await requestFeed(dir, JSON.parse(await text(process.stdin)))
    process.stdout.write(JSON.stringify(result))
    return
  }
  // Compatibility with the previous Claude mod during upgrades.
  if (args.includes("--mark-displayed")) {
    const key = (await text(process.stdin)).trim()
    if (!key) throw new Error("Missing article key")
    return saveReaderState(join(dir, "reader-state.json"), { glanced: { [key]: Date.now() } })
  }
  if (args.includes("--daemon")) return runDaemon(dir, makeProbeLog(dir))
  if (!args.length || args.includes("--cycle")) {
    await requestFeed(dir, { host, id: "startup", state: "refresh" })
  }
}

export function startScheduler(host: HostId, home: string) {
  scheduler(host, home).catch(error => {
    if (process.argv.includes("--upgrade")) {
      console.error("WaitFeed could not update saved stories.", error.message)
      process.exitCode = 1
    }
    if (process.argv.includes("--session") || process.argv.includes("--mark-displayed")) process.exitCode = 1
  }).finally(() => {
    if (process.argv.includes("--daemon")) process.exit()
  })
}
