import assert from "node:assert/strict"
import { once } from "node:events"
import { test } from "node:test"
import { app } from "../server.ts"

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
