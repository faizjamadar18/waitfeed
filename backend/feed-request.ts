import { sourceIds } from "./sources.ts"

export type FeedRequest = {
  deviceId: string
  sources: string[]
  displayedIds: number[]
  playingId: number | null
  waitingIds: number[]
}

const fields = new Set(["deviceId", "sources", "displayedIds", "playingId", "waitingIds"])
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function storyId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647
}

function storyIds(value: unknown, limit: number): number[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > limit) return
  const ids = new Set<number>()
  for (const id of value) {
    if (!storyId(id)) return
    ids.add(id)
  }
  return [...ids]
}

export function parseFeedRequest(body: unknown): FeedRequest | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return
  if (Object.keys(body).some(key => !fields.has(key))) return
  const input = body as Record<string, unknown>
  const { deviceId, sources, playingId = null } = input
  if (typeof deviceId !== "string" || !uuidV4.test(deviceId) || !Array.isArray(sources)) return
  const allowed = sourceIds()
  // Existing installs have Reddit enabled by default. It can only be
  // included in the selection when this server has approval.
  for (const source of sources) if (source !== "R/PROG" && !allowed.includes(source)) return
  const displayedIds = storyIds(input.displayedIds, 200)
  const waitingIds = storyIds(input.waitingIds, 90)
  if (!displayedIds || !waitingIds || (playingId !== null && !storyId(playingId))) return
  const selected = [...new Set(sources.filter(source => allowed.includes(source)))]
  return { deviceId: deviceId.toLowerCase(), sources: selected, displayedIds, playingId, waitingIds }
}
