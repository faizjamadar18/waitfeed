import assert from "node:assert/strict"
import dns from "node:dns"
import { EventEmitter } from "node:events"
import https, { type RequestOptions } from "node:https"
import { Readable } from "node:stream"
import { test } from "node:test"
import { publicDescription } from "../description.ts"

test("page previews only connect to a checked public address and never follow redirects", async t => {
  let address = "192.168.1.1"
  let statusCode = 200
  let html = `<meta content="What's new in Node &amp; TypeScript" property="og:description">`
  type LookupDone = (error: null, ip: string, family: number) => void
  const dnsLookup = t.mock.method(dns, "lookup", (_host: string, _options: object, done: LookupDone) =>
    done(null, address, 4))
  const connected: string[] = []
  const get = t.mock.method(https, "get", (url: URL, options: RequestOptions, receive: (res: Readable) => void) => {
    const request = new EventEmitter()
    queueMicrotask(() => options.lookup!(url.hostname, {}, (error, ip) => {
      if (error) return request.emit("error", error)
      connected.push(String(ip))
      receive(Object.assign(Readable.from([Buffer.from(html)]), {
        statusCode, headers: { "content-type": "text/html", location: "https://localhost/" },
      }))
    }))
    return request
  })

  for (const url of ["http://example.org", "https://127.1", "https://[::1]", "https://example.org:9000",
    "https://user:pass@example.org", "file:///tmp/file"]) {
    assert.equal(await publicDescription(url), undefined)
  }
  assert.equal(get.mock.callCount(), 0)
  const url = "https://example.org/post"
  assert.equal(await publicDescription(url), undefined)
  assert.deepEqual(connected, [])
  address = "93.184.216.34"
  assert.equal(await publicDescription(url), "What's new in Node & TypeScript")
  assert.deepEqual(connected, [address])
  assert.equal(dnsLookup.mock.callCount(), 2)
  statusCode = 302
  assert.equal(await publicDescription(url), undefined)
  assert.equal(get.mock.callCount(), 3)
  statusCode = 200
  html = " ".repeat(65536) + html
  assert.equal(await publicDescription(url), undefined)
})
