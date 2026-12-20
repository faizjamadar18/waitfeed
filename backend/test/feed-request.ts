import assert from "node:assert/strict"
import { test } from "node:test"
import { parseFeedRequest } from "../feed-request.ts"

const deviceId = "a4f48134-f7ad-43a0-9c10-a668394d1443"
const request = { deviceId, sources: ["HN"] }

test("an unapproved Reddit selection leaves other enabled sites available", () => {
  const sources = [...request.sources, "R/PROG"]
  assert.deepEqual(parseFeedRequest({ deviceId, sources })?.sources,
    process.env.WAITFEED_REDDIT_APPROVED === "true" ? sources : request.sources)
})

test("empty sources stay empty and progress IDs are optional and deduplicated", () => {
  assert.deepEqual(parseFeedRequest({ deviceId, sources: [] }), {
    deviceId, sources: [], displayedIds: [], waitingIds: [], playingId: null,
  })
  assert.deepEqual(parseFeedRequest({
    deviceId: deviceId.toUpperCase(), sources: ["The Verge", "HN", "The Verge"],
    displayedIds: [1, 2, 1], playingId: 3, waitingIds: [4, 4, 2147483647],
  }), {
    deviceId, sources: ["The Verge", "HN"], displayedIds: [1, 2], playingId: 3, waitingIds: [4, 2147483647],
  })
})

test("only random device IDs, exact built-in sources and known fields are accepted", () => {
  for (const body of [
    null, [], "HN", { deviceId }, { sources: [] },
    { ...request, deviceId: deviceId.replace("-43a0-", "-13a0-") },
    { ...request, deviceId: "device" }, { ...request, url: "https://example.org" },
    { ...request, sources: "HN" }, { ...request, sources: ["hn"] },
    { ...request, sources: ["HN", "https://example.org"] }, { ...request, sources: [null] },
  ]) assert.equal(parseFeedRequest(body), undefined)
})

test("report limits apply before deduplication and IDs must fit PostgreSQL integers", () => {
  const full = { ...request, displayedIds: Array(200).fill(1), waitingIds: Array(90).fill(2), playingId: null }
  assert.ok(parseFeedRequest(full))
  assert.equal(parseFeedRequest({ ...full, displayedIds: Array(201).fill(1) }), undefined)
  assert.equal(parseFeedRequest({ ...full, waitingIds: Array(91).fill(2) }), undefined)
  assert.equal(parseFeedRequest({ ...request, waitingIds: null }), undefined)
  assert.equal(parseFeedRequest({ ...request, displayedIds: 1 }), undefined)
  for (const id of [0, -1, 1.5, 2147483648, "1", true, {}]) {
    assert.equal(parseFeedRequest({ ...request, playingId: id }), undefined)
    assert.equal(parseFeedRequest({ ...request, displayedIds: [id] }), undefined)
    assert.equal(parseFeedRequest({ ...request, waitingIds: [id] }), undefined)
  }
})
