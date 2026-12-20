import assert from "node:assert/strict"
import { test } from "node:test"
import type { Candidate } from "../candidates.ts"
import { rankCandidates } from "../ranking.ts"

const now = new Date("2026-12-15T12:00:00Z")

function story(id: number, hours: number, scores: Record<string, number | null>): Candidate {
  const url = "https://example.org/" + id
  return {
    id, articleKey: url, url, headline: "Story " + id, description: null,
    date: new Date(now.getTime() - hours * 3_600_000),
    sources: Object.entries(scores).map(([providerId, score]) => ({
      providerId, score, sourceItemId: String(id),
    })),
  }
}

test("freshness counts for 80% and missing popularity contributes zero", () => {
  const hoursAt = (freshness: number) => 24 * Math.log2(100 / freshness)
  const stories = Array.from({ length: 11 }, (_, i) => story(i, 48, { HN: i }))
  stories[9] = story(9, hoursAt(80), { HN: 9 })
  stories.push(story(11, hoursAt(85), { "The Verge": null }))
  const [first, second] = rankCandidates(stories, now)
  assert.equal(first.id, 9)
  assert.equal(first.popularity, 90)
  assert.ok(Math.abs(first.rank - 82) < 0.00001)
  assert.equal(second.id, 11)
  assert.equal(second.popularity, null)
  assert.ok(Math.abs(second.rank - 68) < 0.00001)
})

test("shared links use their best standing, comparing ties and zero within each source", () => {
  const rows = rankCandidates([
    story(1, 0, { HN: 5, GH: 50_000 }),
    story(2, 0, { HN: 5 }),
    story(3, 0, { HN: 0 }),
    story(4, 0, { GH: 60_000 }),
  ], now)
  assert.deepEqual(rows.map(r => [r.id, r.popularity]), [[4, 100], [1, 50], [2, 50], [3, 0]])
})

test("without comparable scores freshness halves daily and links break ties", () => {
  const rows = rankCandidates([
    story(3, 24, { DEV: 7 }),
    story(2, 24, { DEV: 7 }),
    story(4, 48, { DEV: -1 }),
    story(1, 0, { GH: 100 }),
  ], now)
  assert.deepEqual(rows.map(r => [r.id, r.popularity, r.rank]), [
    [1, null, 80], [2, null, 40], [3, null, 40], [4, null, 20],
  ])
})

test("every four scored stories give alternating unscored providers a turn until they run out", () => {
  const rows = rankCandidates([
    ...Array.from({ length: 17 }, (_, i) => story(i + 1, 0, { HN: 17 - i })),
    story(18, 24, { TechCrunch: null }),
    story(19, 25, { TechCrunch: null }),
    story(20, 36, { "The Verge": null }),
  ], now)
  assert.deepEqual(rows.map(r => r.id), [
    1, 2, 3, 4, 18, 5, 6, 7, 8, 20, 9, 10, 11, 12, 19, 13, 14, 15, 16, 17,
  ])
})

test("a naturally selected unscored story restarts the count and a shared link with zero points counts as scored", () => {
  const rows = rankCandidates([
    story(1, 0, { HN: 12 }),
    story(2, 0, { HN: 10 }),
    story(3, 6, { TechCrunch: null }),
    story(4, 24, { TechCrunch: null, GH: 0 }),
    ...Array.from({ length: 4 }, (_, i) => story(i + 5, 25, { DEV: 5 })),
    story(9, 48, { TechCrunch: null }),
    story(10, 60, { "The Verge": null }),
  ], now)
  assert.deepEqual(rows.map(r => r.id), [1, 2, 3, 4, 5, 6, 7, 10, 8, 9])
})
