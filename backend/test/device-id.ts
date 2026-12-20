import assert from "node:assert/strict"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { deviceId } from "../../packages/waitfeed/core/device-id.ts"

test("concurrent first starts share one random ID per WaitFeed directory", async t => {
  const root = await mkdtemp(join(tmpdir(), "waitfeed-device-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, "one")
  const ids = await Promise.all(Array.from({ length: 8 }, () => deviceId(dir)))
  assert.equal(new Set(ids).size, 1)
  assert.match(ids[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.deepEqual(await readdir(dir), ["device-id"])
  assert.equal(await deviceId(dir), ids[0])
  assert.notEqual(await deviceId(join(root, "two")), ids[0])
})
