import { backendEnv } from "./database-url.ts"

export const LEASE_SECONDS = 90
const CACHE_SECONDS = 300

export interface NewsCache {
  getPicks(deviceId: string): Promise<string | null>
  savePicks(deviceId: string, value: string): Promise<void>
  clearPicks(deviceId: string): Promise<void>
  displayed(deviceId: string, nowMs: number): Promise<number[]>
  markDisplayed(deviceId: string, entries: readonly { id: number, expiresAt: number }[]): Promise<void>
  acquire(id: string, owner: string): Promise<boolean>
  owns(id: string, owner: string): Promise<boolean>
  release(id: string, owner: string): Promise<void>
}

const checkOwner = "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end\n"
const release = checkOwner + "return redis.call('DEL', KEYS[1])"

// Each story ID is unique. Its score is the first millisecond it is no
// longer eligible. Expire the entire set when the last story ages out.
const recordHistory = `
  redis.call('ZADD', KEYS[1], unpack(ARGV))
  local last = redis.call('ZREVRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return redis.call('PEXPIREAT', KEYS[1], last[2])
`
const readHistory = `
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
  return redis.call('ZRANGE', KEYS[1], 0, -1)
`

export function connectCache(): NewsCache | undefined {
  // Local PostgreSQL and Neon can assign the same ID to different stories.
  const prefix = process.env.RENDER === "true" ? "waitfeed:render" : "waitfeed"
  const lock = (id: string) => `${prefix}:v1:{${id}}:lock`
  const picks = (id: string) => `${prefix}:v2:{${id}}:picks`
  const history = (id: string) => `${prefix}:v2:{${id}}:displayed`
  const url = backendEnv("UPSTASH_REDIS_REST_URL")?.trim()
  const token = backendEnv("UPSTASH_REDIS_REST_TOKEN")?.trim()
  if (!url && !token) return
  const parsed = url && URL.parse(url)
  if (!url || !token || !parsed || parsed.protocol !== "https:" || parsed.username ||
      parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") {
    throw new Error("Check the Upstash REST URL and token")
  }

  const command = async (...args: (string | number)[]): Promise<unknown> => {
    try {
      const res = await fetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(3000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(args),
      })
      if (!res.ok) {
        await res.body?.cancel()
        throw new Error()
      }
      const reply = await res.json() as { result?: unknown, error?: unknown }
      if (reply.error !== undefined || reply.result === undefined) throw new Error()
      return reply.result
    } catch {
      // Upstream responses and fetch exceptions can contain private details.
      throw new Error("Redis request failed")
    }
  }

  return {
    async getPicks(deviceId) {
      const result = await command("GET", picks(deviceId))
      if (result === null || typeof result === "string") return result
      throw new Error("Unexpected Redis response")
    },
    async savePicks(deviceId, value) {
      await command("SET", picks(deviceId), value, "EX", CACHE_SECONDS)
    },
    async clearPicks(deviceId) {
      await command("DEL", picks(deviceId))
    },
    async displayed(deviceId, nowMs) {
      const result = await command("EVAL", readHistory, 1, history(deviceId), nowMs)
      if (!Array.isArray(result)) throw new Error("Unexpected Redis response")
      const ids = result.map(Number)
      if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error("Unexpected Redis response")
      return ids
    },
    async markDisplayed(deviceId, entries) {
      if (!entries.length) return
      const pairs = entries.flatMap(({ id, expiresAt }) => [expiresAt, id])
      await command("EVAL", recordHistory, 1, history(deviceId), ...pairs)
    },
    async acquire(id, owner) {
      return await command("SET", lock(id), owner, "NX", "EX", LEASE_SECONDS) === "OK"
    },
    async owns(id, owner) {
      return await command("GET", lock(id)) === owner
    },
    async release(id, owner) {
      await command("EVAL", release, 1, lock(id), owner)
    },
  }
}
