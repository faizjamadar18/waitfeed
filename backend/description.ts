import dns from "node:dns"
import type { IncomingMessage } from "node:http"
import https from "node:https"
import { isIP, type LookupFunction } from "node:net"
import ipaddr from "ipaddr.js"
import { decodeEntities, truncateSentence } from "../packages/waitfeed/core/ticker.ts"

const MAX_BYTES = 64 * 1024

// Resolve once inside the socket's lookup. The checked address is the one
// used for the connection, while TLS still verifies the original hostname.
const publicLookup: LookupFunction = (host, _options, done) => {
  dns.lookup(host, { family: 4 }, (error, address) => {
    if (error) return done(error, "")
    // Azure's platform endpoint also uses an otherwise routable address.
    if (ipaddr.parse(address).range() !== "unicast" || address === "168.63.129.16") {
      return done(new Error("Non-public address"), "")
    }
    done(null, address, 4)
  })
}

function description(html: string) {
  for (const [tag] of html.matchAll(/<meta\b[^<>]{1,4096}>/gi)) {
    if (!/\s(?:name|property)\s*=\s*["'](?:og:)?description["']/i.test(tag)) continue
    const text = tag.match(/\scontent\s*=\s*(["'])(.*?)\1/is)?.[2]
    if (!text) continue
    const clean = decodeEntities(text).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()
    if (clean.length >= 15) return truncateSentence(clean, 240)
  }
}

/** Optional preview for a provider's article link. Never follow redirects. */
export async function publicDescription(link: string): Promise<string | undefined> {
  try {
    const url = new URL(link)
    const host = url.hostname
    // IP literals bypass Node's lookup hook.
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !host.includes(".") || host.startsWith("[") || isIP(host)) return

    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      https.get(url, {
        agent: false, family: 4, lookup: publicLookup, signal: AbortSignal.timeout(4000),
        headers: { Accept: "text/html", "User-Agent": "WaitFeed/2.0 (article preview)" },
      }, resolve).on("error", reject)
    })
    if (response.statusCode !== 200 || !/^text\/html\b/i.test(response.headers["content-type"] ?? "")) {
      response.destroy()
      return
    }
    const chunks: Buffer[] = []
    let remaining = MAX_BYTES
    for await (const chunk of response) {
      chunks.push(chunk.subarray(0, remaining))
      remaining -= chunk.length
      if (remaining <= 0) break
    }
    return description(Buffer.concat(chunks).toString("utf8"))
  } catch {
    // A failed preview leaves the saved headline available.
    return undefined
  }
}
