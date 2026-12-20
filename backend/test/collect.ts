import assert from "node:assert/strict"
import { test } from "node:test"
import { readSources } from "../sources.ts"

test("only due sources run, a failed feed backs off and the others keep their scores", async t => {
  const url = "https://example.org/story"
  const calls = t.mock.method(globalThis, "fetch", async (address: string) => {
    if (address.includes("reddit.com")) return new Response(null, { status: 429, headers: { "retry-after": "600" } })
    if (address.includes("topstories")) return Response.json([42])
    if (address.includes("/item/42")) return Response.json({ id: 42, title: "A new release", url, score: 41 })
    return Response.json([
      { id: 1, title: "A new release", url, positive_reactions_count: 0 },
      { id: 2, title: "Missing link", url: "bad" },
      { id: 3, title: "垃圾 新闻", url: url + "3" },
      { id: 4, title: "junk", url: url + "4" },
    ])
  })
  const future = new Date(Date.now() + 60000)
  const states = [{ providerId: "GH", nextFetchAt: future, failures: 0 }]
  assert.deepEqual(await readSources([], states), [])
  await assert.rejects(readSources(["https://example.org"], states))
  assert.equal(calls.mock.callCount(), 0)
  const now = Date.now()
  const results = await readSources(["HN", "DEV", "GH", "R/PROG"], states, true)
  assert.equal(calls.mock.callCount(), 4)
  assert.deepEqual(results.flatMap(r => r.items.map(i => [i.url, i.score])), [[url, 41], [url, 0]])
  const reddit = results.find(r => r.providerId === "R/PROG")!
  assert.equal(reddit.state.failures, 1)
  assert.ok(reddit.state.nextFetchAt.getTime() >= now + 600000)
})

test("publisher feeds keep only the original headline, summary and direct link", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(`
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry><id>one</id><title>A new story</title><link href="https://www.theverge.com/story"/>
        <summary>Public summary</summary><content>Full article</content></entry>
      <entry><title>Other site</title><link href="https://example.org/"/></entry>
    </feed>`, { headers: { etag: "abc" } }))
  const [result] = await readSources(["The Verge"], [])
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].context, "Public summary")
  assert.equal(result.items[0].score, undefined)
  assert.ok("etag" in result.state)
  assert.equal(result.state.etag, "abc")
})

test("Reddit requires approval and reuses the last successful feed check", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get("If-None-Match"), "previous")
    return new Response(null, { status: 304 })
  })
  const state = { providerId: "R/PROG", nextFetchAt: null, failures: 1, etag: "previous" }
  assert.deepEqual(await readSources(["R/PROG"], [state], false), [])
  assert.equal(fetch.mock.callCount(), 0)
  const [result] = await readSources(["R/PROG"], [state], true)
  assert.deepEqual(result.items, [])
  assert.equal(result.state.failures, 0)
  assert.ok("etag" in result.state)
  assert.equal(result.state.etag, "previous")
})
