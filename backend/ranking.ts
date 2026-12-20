import type { Candidate } from "./candidates.ts"

const DAY = 86_400_000

// Rank the entire selection before taking the first 20 stories.
export function rankCandidates(candidates: readonly Candidate[], now: Date) {
  const scores = new Map<string, number[]>()
  for (const article of candidates) {
    for (const { providerId, score } of article.sources) {
      if (score === null || !Number.isFinite(score) || score < 0) continue
      const group = scores.get(providerId) ?? []
      group.push(score)
      scores.set(providerId, group)
    }
  }
  for (const group of scores.values()) group.sort((a, b) => a - b)

  const ranked = candidates.map(article => {
    const days = Math.max(0, now.getTime() - article.date.getTime()) / DAY
    const freshness = 100 * 0.5 ** days
    let popularity: number | null = null
    let hasScore = false
    for (const { providerId, score } of article.sources) {
      if (score === null || !Number.isFinite(score) || score < 0) continue
      hasScore = true
      const group = scores.get(providerId)
      if (!group || group[0] === group.at(-1)) continue
      // The first position counts strictly lower scores. Exclude the story
      // itself from the denominator, so beating 9 of 10 peers earns 90.
      const lower = group.indexOf(score)
      if (lower >= 0) popularity = Math.max(popularity ?? 0, 100 * lower / (group.length - 1))
    }
    const rank = 0.8 * freshness + 0.2 * (popularity ?? 0)
    return { ...article, freshness, popularity, rank, hasScore, reserved: false }
  }).sort((a, b) => b.rank - a.rank || b.date.getTime() - a.date.getTime() ||
    (a.articleKey < b.articleKey ? -1 : a.articleKey > b.articleKey ? 1 : 0))

  // After four scored stories, give the least recently shown unscored
  // provider a turn. Scanning in rank order breaks ties by the best story.
  const lastShown = new Map<string, number>()
  let consecutive = 0
  for (let i = 0; i < ranked.length; i++) {
    if (consecutive === 4) {
      let pick = -1
      let oldest = Infinity
      for (let j = i; j < ranked.length; j++) {
        if (ranked[j].hasScore) continue
        for (const { providerId } of ranked[j].sources) {
          const last = lastShown.get(providerId) ?? -1
          if (last < oldest) {
            oldest = last
            pick = j
          }
        }
      }
      if (pick < 0) break
      const [story] = ranked.splice(pick, 1)
      story.reserved = true
      ranked.splice(i, 0, story)
    }
    if (ranked[i].hasScore) {
      consecutive++
    } else {
      consecutive = 0
      for (const { providerId } of ranked[i].sources) lastShown.set(providerId, i)
    }
  }
  return ranked
}
