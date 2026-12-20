-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "articles" (
    "id" SERIAL NOT NULL,
    "article_key" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "description" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "first_fetched_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "articles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "article_sources" (
    "article_id" INTEGER NOT NULL,
    "provider_id" TEXT NOT NULL,
    "source_item_id" TEXT NOT NULL,
    "score" INTEGER,

    CONSTRAINT "article_sources_pkey" PRIMARY KEY ("article_id","provider_id")
);

-- CreateTable
CREATE TABLE "provider_state" (
    "provider_id" TEXT NOT NULL,
    "last_success_at" TIMESTAMPTZ(3),
    "next_fetch_at" TIMESTAMPTZ(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "etag" TEXT,
    "last_modified" TEXT,

    CONSTRAINT "provider_state_pkey" PRIMARY KEY ("provider_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "articles_article_key_key" ON "articles"("article_key");

-- CreateIndex
CREATE INDEX "articles_published_at_idx" ON "articles"("published_at");

-- CreateIndex
CREATE INDEX "article_sources_provider_id_source_item_id_idx" ON "article_sources"("provider_id", "source_item_id");

-- AddForeignKey
ALTER TABLE "article_sources" ADD CONSTRAINT "article_sources_article_id_fkey" FOREIGN KEY ("article_id") REFERENCES "articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
