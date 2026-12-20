import { Prisma, type Article, type ArticleSource } from "./generated/prisma/client.ts"

export const MAX_AGE_MS = 72 * 60 * 60 * 1000
const LIMIT = 200

export type Candidate = Pick<Article, "id" | "articleKey" | "url" | "headline" | "description"> & {
  date: Date
  sources: Omit<ArticleSource, "articleId">[]
}

export async function loadCandidates(db: Prisma.TransactionClient, enabled: readonly string[], now: Date,
  excluded: readonly number[] = []): Promise<Candidate[]> {
  if (!enabled.length) return []
  const cutoff = new Date(now.getTime() - MAX_AGE_MS)
  // Group before limiting so a shared link uses one place and keeps all enabled scores.
  return db.$queryRaw<Candidate[]>`
    SELECT a.id, a.article_key AS "articleKey", a.url, a.headline, a.description,
           COALESCE(a.published_at, a.first_fetched_at) AS date,
           json_agg(json_build_object(
             'providerId', s.provider_id, 'sourceItemId', s.source_item_id, 'score', s.score
           ) ORDER BY s.provider_id COLLATE "C") AS sources
    FROM articles a
    JOIN article_sources s ON s.article_id = a.id
    WHERE s.provider_id IN (${Prisma.join([...enabled])})
      AND a.id <> ALL(${excluded}::int[])
      AND COALESCE(a.published_at, a.first_fetched_at) BETWEEN ${cutoff} AND ${now}
    GROUP BY a.id
    ORDER BY date DESC, a.article_key COLLATE "C" ASC
    LIMIT ${LIMIT}
  `
}
