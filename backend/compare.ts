import { loadCandidates } from "./candidates.ts"
import { rankCandidates } from "./ranking.ts"
import { sourceIds } from "./sources.ts"
import { connectDatabase } from "./storage.ts"

// Read one snapshot so both orders see identical stories and scores.
async function compare(enabled: string[]) {
  const db = connectDatabase()
  const now = new Date()
  const newest = await loadCandidates(db, enabled, now).finally(() => db.$disconnect())
  console.log(newest.length, "eligible stories from the last 72 hours")
  if (!newest.length) return

  const ranked = rankCandidates(newest, now)
  const byId = new Map(ranked.map(row => [row.id, row]))
  const byDate = newest.map(row => byId.get(row.id)!)
  const first = byDate.slice(0, 20)
  const top = ranked.slice(0, 20)

  function summary(order: string, rows: typeof ranked) {
    const comparable = rows.flatMap(row => row.popularity === null ? [] : [row.popularity])
    const hours = rows.map(row => (now.getTime() - row.date.getTime()) / 3_600_000)
    const average = (values: number[]) => values.length
      ? (values.reduce((total, n) => total + n, 0) / values.length).toFixed(1) : "n/a"
    return {
      order, stories: rows.length, unscored: rows.filter(row => !row.hasScore).length,
      averageHoursOld: average(hours), averagePopularity: average(comparable),
    }
  }
  console.table([summary("All", ranked), summary("Newest first", first), summary("80/20", top)])
  console.log("Stories in both shortlists", top.filter(row => first.includes(row)).length)

  function label(row: typeof ranked[number]) {
    return "[" + row.sources.map(s => s.providerId).join("/") + "] " + row.headline.slice(0, 45)
  }
  console.table(first.map((story, index) => ({
    position: index + 1, newest: label(story), ranked: label(top[index]),
    score: top[index].rank.toFixed(1), reserved: top[index].reserved,
  })))
}

const args = process.argv.slice(2)
const enabled = sourceIds()
if (args.some(id => !enabled.includes(id))) {
  console.error("Choose from the enabled sources", enabled.join(", "))
  process.exitCode = 1
} else {
  await compare(args.length ? args : enabled)
}
