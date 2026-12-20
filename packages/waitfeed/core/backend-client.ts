import { deviceId } from "./device-id"
import type { FeedItem, FeedSource } from "./types"

export type BackendStory = { serverId: number; item: FeedItem }
type Progress = { displayedIds: number[]; playingId: number | null; waitingIds: number[] }
type Delivery = { stories: BackendStory[]; historySaved: boolean; retryAfterSeconds?: number }

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/\p{Cc}/u.test(value)
}

// The backend ID is for progress reports. Keep the original provider IDs
// and scores so all four readers can use the same local story format.
function story(row: unknown, enabled: string[]): BackendStory {
  if (!record(row)) throw new Error("Invalid feed story")
  const { id, headline, description, url, date, sources } = row
  const link = text(url) && URL.parse(url)
  const time = typeof date === "string" ? Date.parse(date) : NaN
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > 2147483647 ||
      !text(headline) || (description != null && !text(description)) ||
      !link || !/^https?:\/\//i.test(url) || link.username || link.password || /[\s\\]/.test(url) ||
      !Number.isFinite(time) || !Array.isArray(sources) || !sources.length || sources.length > enabled.length) {
    throw new Error("Invalid feed story")
  }
  const refs = sources.map((source: unknown): FeedSource => {
    if (!record(source)) throw new Error("Invalid feed source")
    const { providerId, sourceItemId, score } = source
    if (!text(providerId) || !enabled.includes(providerId) || !text(sourceItemId) ||
        (score != null && (typeof score !== "number" || !Number.isSafeInteger(score)))) {
      throw new Error("Invalid feed source")
    }
    return { providerId, source: providerId, id: sourceItemId, score: score ?? undefined }
  })
  return {
    serverId: id,
    item: { ...refs[0], sources: refs, title: headline, url, context: description ?? undefined, time },
  }
}

export function backendOrigin(): string {
  const base = process.env.WAITFEED_BACKEND_URL?.trim()
  if (!base) return "https://waitfeed-backend.onrender.com"
  if (base === "http://127.0.0.1:3001") return base
  const url = URL.parse(base)
  if (!url || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(base)) {
    throw new Error("WAITFEED_BACKEND_URL must be an HTTPS origin without credentials or a path")
  }
  return url.origin
}

export async function requestFeed(
  dir: string, sources: string[], { displayedIds, playingId, waitingIds }: Progress, signal: AbortSignal,
): Promise<Delivery> {
  const endpoint = backendOrigin() + "/v1/feed"
  const device = await deviceId(dir)
  signal.throwIfAborted()
  const response = await fetch(endpoint, {
    method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId: device, sources, displayedIds, playingId, waitingIds }),
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    const seconds = Number(response.headers.get("Retry-After"))
    throw Object.assign(new Error("Feed HTTP " + response.status), {
      retryAfterSeconds: Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined,
    })
  }
  const body: unknown = await response.json()
  if (!record(body) || !Array.isArray(body.items) || body.items.length > 20 ||
      typeof body.historySaved !== "boolean") throw new Error("Invalid feed reply")
  const { retryAfterSeconds, historySaved } = body
  if (retryAfterSeconds !== undefined && (typeof retryAfterSeconds !== "number" ||
      !Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds <= 0)) throw new Error("Invalid retry delay")
  return { stories: body.items.map(row => story(row, sources)), historySaved, retryAfterSeconds }
}
