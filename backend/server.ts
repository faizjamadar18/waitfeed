import express, { type ErrorRequestHandler } from "express"
import type { FeedReply } from "./delivery.ts"
import { parseFeedRequest, type FeedRequest } from "./feed-request.ts"

type Deliver = (input: FeedRequest) => Promise<FeedReply>

// Keep /health independent of the generated Prisma client and credentials.
const deliverDefault: Deliver = async input => (await import("./delivery.ts")).deliverFeed(input)

export function createApp(deliver: Deliver = deliverDefault) {
  const app = express()
  app.get("/health", (_request, response) => {
    response.type("text/plain").send("OK")
  })

  app.post("/v1/feed", express.json({ limit: "16kb" }), async (request, response) => {
    response.set("Cache-Control", "no-store")
    const input = parseFeedRequest(request.body)
    if (!input) {
      response.status(400).json({ error: "Invalid feed request" })
      return
    }
    const reply = await deliver(input)
    if (reply.retryAfterSeconds) response.set("Retry-After", String(reply.retryAfterSeconds))
    response.json(reply)
  })

  const onError: ErrorRequestHandler = (error, _request, response, _next) => {
    response.set("Cache-Control", "no-store")
    const status = error?.status
    if (status === 400 || status === 413 || status === 415) {
      response.status(status).json({ error: "Invalid request body" })
      return
    }
    response.status(503).set("Retry-After", "30").json({ error: "Feed temporarily unavailable" })
  }
  app.use(onError)
  return app
}

export const app = createApp()

export function listenAddress(env: NodeJS.ProcessEnv) {
  if (env.RENDER !== "true") return { host: "127.0.0.1", port: 3001 }
  const port = Number(env.PORT ?? "10000")
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid Render PORT")
  return { host: "0.0.0.0", port }
}

if (import.meta.main) {
  const { host, port } = listenAddress(process.env)
  if (process.env.RENDER === "true") {
    // Check the service's own variables, without relying on a local .env
    // or contacting either provider during startup or health checks.
    const db = URL.parse(process.env.DATABASE_URL ?? "")
    if (!db || !["postgresql:", "postgres:"].includes(db.protocol) ||
        !db.hostname || !db.username || !db.password || db.pathname.length < 2) {
      throw new Error("Set DATABASE_URL to the Neon PostgreSQL connection string")
    }
    const { connectCache } = await import("./redis.ts")
    if (!process.env.UPSTASH_REDIS_REST_URL?.trim() ||
        !process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || !connectCache()) {
      throw new Error("Set the Upstash REST URL and token")
    }
  }
  app.listen(port, host).once("listening", () => {
    console.log(`WaitFeed backend listening at http://${host}:${port}`)
  })
}
