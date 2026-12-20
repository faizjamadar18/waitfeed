// Shared by the local daemon and server collector. Each keeps its own clock.
const intervals: Record<string, number> = { HN: 5, DEV: 15, GH: 30, "R/PROG": 10 }

export function providerIntervalMs(id: string) {
  return (intervals[id] ?? 10) * 60_000
}

export function providerRetryMs(failures: number, error: unknown) {
  const minutes = failures > 4 ? 30 : 2 ** (failures - 1)
  return Math.max(minutes * 60_000, (error as { retryAfterMs?: number })?.retryAfterMs ?? 0)
}
