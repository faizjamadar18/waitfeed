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

if (import.meta.main) {
  const host = "127.0.0.1"
  const port = 3001
  app.listen(port, host).once("listening", () => {
    console.log(`WaitFeed backend listening at http://${host}:${port}`)
  })
}
