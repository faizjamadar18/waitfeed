import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { connectDatabase, saveArticles, removeExpired } from "../storage.ts"

test("PostgreSQL keeps one story per link, updates scores and expires old stories", async t => {
  const db = connectDatabase()
  t.after(() => db.$disconnect())
  const prefix = `https://example.org/${randomUUID()}/`
  const stories = Array.from({ length: 100 }, (_, i) => ({
    id: `hn-${i}`, source: "HN", title: `Story ${i}`, url: prefix + i,
    context: "Original description", score: i, time: Date.now(),
  }))
  const rollback = new Error("Roll back test data")

  await assert.rejects(db.$transaction(async tx => {
    const count = () => tx.article.count({ where: { articleKey: { startsWith: prefix } } })
    await saveArticles(tx, stories.slice(0, 90))
    assert.equal(await count(), 90)
    const where = { articleKey: prefix + "0" }
    const original = await tx.article.findUniqueOrThrow({ where })
    await saveArticles(tx, stories)
    await saveArticles(tx, stories.map(item => ({ ...item, score: item.score + 10 })))
    await saveArticles(tx, [{
      id: "reddit-1", source: "R/PROG", title: "Same story",
      url: prefix.replace("example.org", "EXAMPLE.ORG") + "0", time: NaN,
      sources: [
        { providerId: "R/PROG", source: "R/PROG", id: "reddit-1" },
        { providerId: "DEV", source: "DEV", id: "dev-1", score: 0 },
      ],
    }])
    assert.equal(await count(), 100)
    const saved = await tx.article.findUniqueOrThrow({
      where, include: { sources: { orderBy: { providerId: "asc" } } },
    })
    assert.equal(saved.id, original.id)
    assert.deepEqual(saved.firstFetchedAt, original.firstFetchedAt)
    assert.deepEqual(saved.publishedAt, original.publishedAt)
    assert.equal(saved.description, original.description)
    assert.deepEqual(saved.sources.map(s => [s.providerId, s.score]), [
      ["DEV", 0], ["HN", 10], ["R/PROG", null],
    ])

    const now = new Date("2000-01-10T00:00:00Z")
    const old = new Date("2000-01-01T00:00:00Z")
    await tx.article.update({ where, data: { publishedAt: old } })
    await tx.article.update({
      where: { articleKey: prefix + "1" }, data: { publishedAt: null, firstFetchedAt: old },
    })
    await removeExpired(tx, now)
    assert.equal(await count(), 98)
    assert.equal(await tx.articleSource.count({ where: { articleId: original.id } }), 0)
    throw rollback
  }, { timeout: 30000 }), error => error === rollback)
})
