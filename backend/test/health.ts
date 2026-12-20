import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { once } from "node:events"
import { test } from "node:test"
import { app, listenAddress } from "../server.ts"

test("only Render exposes the server and uses its assigned port", () => {
  assert.deepEqual(listenAddress({}), { host: "127.0.0.1", port: 3001 })
  assert.deepEqual(listenAddress({ PORT: "5000" }), { host: "127.0.0.1", port: 3001 })
  assert.deepEqual(listenAddress({ RENDER: "true", PORT: "8080" }), { host: "0.0.0.0", port: 8080 })
  assert.deepEqual(listenAddress({ RENDER: "true" }), { host: "0.0.0.0", port: 10000 })
  assert.throws(() => listenAddress({ RENDER: "true", PORT: "0" }), /PORT/)
})

test("Render rejects missing or malformed credentials before listening and never logs values", () => {
  const env = {
    ...process.env, RENDER: "true",
    DATABASE_URL: "postgresql://user:private-value@example.org/db",
    UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "private-value",
  }
  for (const invalid of [
    { DATABASE_URL: "" }, { DATABASE_URL: "https://private-value.example.org" },
    { UPSTASH_REDIS_REST_URL: "http://private-value.example.org" },
    { UPSTASH_REDIS_REST_TOKEN: "" },
  ]) {
    const result = spawnSync(process.execPath, ["server.ts"], {
      cwd: new URL("../", import.meta.url), env: { ...env, ...invalid }, encoding: "utf8", timeout: 3000,
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /DATABASE_URL|Upstash/)
    assert.doesNotMatch(result.stdout + result.stderr, /private-value|listening at/)
  }
})

test("GET /health returns OK without a database or news providers", async t => {
  const server = app.listen(0, "127.0.0.1")
  t.after(() => { server.close() })
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")

  const response = await fetch(`http://127.0.0.1:${address.port}/health`)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), "OK")
})
