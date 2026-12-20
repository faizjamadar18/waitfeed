import { PrismaPg } from "@prisma/adapter-pg"
import { databaseUrl } from "./database-url.ts"
import { PrismaClient, type Prisma } from "./generated/prisma/client.ts"
import { itemKey } from "../packages/waitfeed/core/item-key.ts"
import type { FeedItem } from "../packages/waitfeed/core/types.ts"

export function connectDatabase() {
  const connectionString = databaseUrl()
  if (!connectionString) throw new Error("Set DATABASE_URL for the WaitFeed backend.")
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) })
}

// Pass a transaction after collecting a batch. The ticker uses the same link key.
export async function saveArticles(tx: Prisma.TransactionClient, items: FeedItem[]) {
  for (const item of items) {
    const articleKey = itemKey(item)
    const published = new Date(item.time ?? NaN)
    const details = {
      headline: item.title,
      description: item.context || undefined,
      publishedAt: Number.isFinite(published.getTime()) ? published : undefined,
    }
    const { id: articleId } = await tx.article.upsert({
      where: { articleKey },
      create: { articleKey, url: item.url, ...details },
      update: details,
      select: { id: true },
    })
    for (const source of item.sources ?? [item]) {
      const providerId = source.providerId ?? source.source
      const values = { sourceItemId: source.id, score: source.score }
      await tx.articleSource.upsert({
        where: { articleId_providerId: { articleId, providerId } },
        create: { articleId, providerId, ...values },
        update: values,
      })
    }
  }
}

export function removeExpired(tx: Prisma.TransactionClient, now = new Date()) {
  const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
  return tx.article.deleteMany({
    where: {
      OR: [
        { publishedAt: { lt: cutoff } },
        { publishedAt: null, firstFetchedAt: { lt: cutoff } },
      ],
    },
    limit: 100,
  })
}
