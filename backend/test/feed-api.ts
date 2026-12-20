import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { test, type TestContext } from "node:test"
import { createApp } from "../server.ts"

const request = { deviceId: randomUUID(), sources: ["HN"] }

async function start(t: TestContext, deliver: NonNullable<Parameters<typeof createApp>[0]>) {
  const server = createApp(deliver).listen(0, "127.0.0.1")
  t.after(() => { server.close() })
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  return (body: unknown) => fetch(`http://127.0.0.1:${address.port}/v1/feed`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

test("POST /v1/feed forwards device progress and keeps the ordered reply private", async t => {
  const input = { ...request, displayedIds: [1], playingId: 2, waitingIds: [3] }
  const items = [7, 4].map(id => ({
    id, headline: "Story " + id, description: null, url: "https://example.org/" + id,
    date: "2026-12-20T01:00:00.000Z", sources: [{ providerId: "HN", sourceItemId: String(id), score: 0 }],
  }))
  const post = await start(t, async received => {
    assert.deepEqual(received, input)
    return { items, historySaved: true }
  })
  const response = await post(input)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("cache-control") ?? "", /no-store/)
  assert.deepEqual(await response.json(), { items, historySaved: true })
})

test("invalid, unknown and oversized requests never trigger delivery", async t => {
  let calls = 0
  const post = await start(t, async () => {
    calls++
    return { items: [], historySaved: true }
  })
  for (const body of ["{", {}, { ...request, sources: ["unknown"] },
    { ...request, sources: ["https://example.org/feed"] }, { ...request, url: "https://example.org" }]) {
    assert.equal((await post(body)).status, 400)
  }
  assert.equal((await post({ ...request, extra: "a".repeat(16 * 1024) })).status, 413)
  assert.equal(calls, 0)
})

test("empty feeds signal when to retry and backend errors stay private", async t => {
  let calls = 0
  const post = await start(t, async () => {
    if (++calls > 1) throw new Error("private-backend-secret")
    return { items: [], historySaved: true, retryAfterSeconds: 45 }
  })
  const empty = await post(request)
  assert.equal(empty.status, 200)
  assert.equal(empty.headers.get("retry-after"), "45")
  assert.deepEqual(await empty.json(), { items: [], historySaved: true, retryAfterSeconds: 45 })
  const failed = await post(request)
  assert.equal(failed.status, 503)
  assert.doesNotMatch(await failed.text(), /private-backend-secret/)
})
