import assert from "node:assert/strict"
import { test } from "node:test"
import { connectCache } from "../redis.ts"

// Node runs each test file in its own process. Never use local credentials.
process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io"
process.env.UPSTASH_REDIS_REST_TOKEN = "test-token"

test("Render and local databases cannot share article IDs or locks", async t => {
  const keys: string[] = []
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const args = JSON.parse(String(options.body))
    keys.push(args[0] === "EVAL" ? args[3] : args[1])
    return Response.json({ result: args[0] === "EVAL" ? [] : null })
  })
  const prior = process.env.RENDER
  try {
    for (const mode of ["false", "true"]) {
      process.env.RENDER = mode
      const cache = connectCache()!
      await cache.getPicks("alice")
      await cache.displayed("alice", 1000)
      await cache.owns("HN", "owner")
    }
    assert.equal(new Set(keys).size, 6)
  } finally {
    if (prior === undefined) delete process.env.RENDER
    else process.env.RENDER = prior
  }
})

test("device picks expire after five minutes and only the owner can release a source lock", async t => {
  const replies = ["OK", null, 0, "a", "a", "OK", "[]", null, 1]
  const commands: (string | number)[][] = []
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://example.upstash.io")
    assert.equal(options.method, "POST")
    assert.equal(options.redirect, "error")
    assert.ok(options.signal)
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer test-token")
    commands.push(JSON.parse(String(options.body)))
    return Response.json({ result: replies.shift() })
  })
  const cache = connectCache()!
  assert.equal(await cache.acquire("HN", "a"), true)
  assert.equal(await cache.acquire("HN", "b"), false)
  await cache.release("HN", "b")
  assert.equal(await cache.owns("HN", "a"), true)
  assert.equal(await cache.owns("HN", "b"), false)
  const lock = "waitfeed:v1:{HN}:lock"
  assert.deepEqual(commands[0], ["SET", lock, "a", "NX", "EX", 90])
  assert.equal(commands[2][0], "EVAL")
  assert.match(String(commands[2][1]), /GET.*KEYS\[1\].*ARGV\[1\]/)
  assert.deepEqual(commands[2].slice(2), [1, lock, "b"])
  assert.deepEqual(commands[3], ["GET", lock])
  await cache.savePicks("alice", "[]")
  assert.equal(await cache.getPicks("alice"), "[]")
  assert.equal(await cache.getPicks("bob"), null)
  await cache.clearPicks("alice")
  const picks = "waitfeed:v2:{alice}:picks"
  assert.deepEqual(commands.slice(5), [
    ["SET", picks, "[]", "EX", 300], ["GET", picks], ["GET", "waitfeed:v2:{bob}:picks"], ["DEL", picks],
  ])
})

test("displayed IDs use separate device keys with story-specific expiry times", async t => {
  const commands: (string | number)[][] = []
  const replies = [1, ["12"], []]
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    commands.push(JSON.parse(String(options.body)))
    return Response.json({ result: replies.shift() })
  })
  const cache = connectCache()!
  await cache.markDisplayed("alice", [])
  await cache.markDisplayed("alice", [{ id: 12, expiresAt: 3000 }, { id: 9, expiresAt: 2000 }])
  assert.deepEqual(await cache.displayed("alice", 2000), [12])
  assert.deepEqual(await cache.displayed("bob", 2000), [])
  const key = "waitfeed:v2:{alice}:displayed"
  assert.deepEqual(commands[0].slice(2), [1, key, 3000, 12, 2000, 9])
  assert.match(String(commands[0][1]), /ZADD.*ZREVRANGE.*PEXPIREAT/s)
  assert.deepEqual(commands[1].slice(2), [1, key, 2000])
  assert.match(String(commands[1][1]), /ZREMRANGEBYSCORE.*ZRANGE/s)
  assert.deepEqual(commands[2].slice(2), [1, "waitfeed:v2:{bob}:displayed", 2000])
})

test("network and Redis errors are distinct from misses and do not expose credentials", async t => {
  const cache = connectCache()!
  const responses = [Response.json({ result: null }), Response.json({ error: "test-token" }),
    new Response("test-token", { status: 401 })]
  t.mock.method(globalThis, "fetch", async () => {
    const response = responses.shift()
    if (!response) throw new Error("test-token")
    return response
  })
  assert.equal(await cache.getPicks("alice"), null)
  for (let i = 0; i < 3; i++) await assert.rejects(cache.getPicks("alice"), { message: "Redis request failed" })
})
