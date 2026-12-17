// Tests for WaitFeed's pure ticker helpers (feeds do real network I/O and are
// verified by hand + tsc; the parsing/merge/format layer is what can regress).
import { describe, expect, it } from "vitest"
import { DEFAULT_CONFIG } from "../packages/waitfeed/core/config"
import { rssProviderId } from "../packages/waitfeed/core/feeds"
import {
  decodeEntities,
  dropJunk,
  dropNonEnglish,
  formatAgo,
  formatDividerLine,
  BELOW_PROMPT_DIVIDER_GLYPHS,
  formatDuration,
  formatMeta,
  hasForeignScript,
  headline,
  headlineParts,
  isContextDuplicate,
  isJunkTitle,
  linkLabel,
  mergeItems,
  preferredSource,
  retainMerge,
  stripHtmlTags,
  truncate,
} from "../packages/waitfeed/core/ticker"
import type { FeedItem } from "../packages/waitfeed/core/types"
import { buildStoryPrompt, cleanStory, isFreeTierGate, isNeedsMoreReply, isStoryable, NEEDS_MORE } from "../packages/waitfeed/core/llm"
import { truncateSentence } from "../packages/waitfeed/core/ticker"

const MIN = 60_000
const HOUR = 3_600_000

const item = (over: Partial<FeedItem> = {}): FeedItem => ({
  id: `t-${Math.random().toString(36).slice(2)}`,
  source: "HN",
  title: "Some headline",
  url: `https://example.com/${Math.random().toString(36).slice(2)}`,
  ...over,
})

describe("formatAgo", () => {
  it("returns '' for unknown time", () => {
    expect(formatAgo(undefined)).toBe("")
    expect(formatAgo(0)).toBe("")
  })
  it("formats minutes, hours and days", () => {
    const now = Date.now()
    expect(formatAgo(now - 30_000)).toBe("now")
    expect(formatAgo(now - 2 * 60_000)).toBe("2m")
    expect(formatAgo(now - 3 * 3_600_000)).toBe("3h")
    expect(formatAgo(now - 5 * 86_400_000)).toBe("5d")
  })
})

describe("formatDuration", () => {
  it("formats short waits in seconds and long ones in m/s", () => {
    expect(formatDuration(500)).toBe("1s")
    expect(formatDuration(48_000)).toBe("48s")
    expect(formatDuration(92_000)).toBe("1m 32s")
    expect(formatDuration(60_000)).toBe("1m")
    expect(formatDuration(3_600_000)).toBe("1h")
  })
})

describe("truncate", () => {
  it("collapses whitespace", () => {
    expect(truncate("  a\n\n b \t c  ", 20)).toBe("a b c")
  })
  it("caps long text with an ellipsis", () => {
    expect(truncate("abcdefghij", 5)).toBe("abcd…")
  })
})

describe("truncateSentence (v2 store rule: never end mid-sentence)", () => {
  it("keeps short text untouched", () => {
    expect(truncateSentence("Short.", 10)).toBe("Short.")
  })
  it("ends at the last complete sentence inside the cap", () => {
    const out = truncateSentence(
      "First sentence here. The rest of this description drags far beyond the tiny limit for sure.",
      40,
    )
    expect(out).toBe("First sentence here.")
  })
  it("accepts a sentence that ends exactly at the cap", () => {
    expect(truncateSentence("Done and finished.", 18)).toBe("Done and finished.")
  })
  it("skips abbreviation dots (e.g. the. next words are lowercase)", () => {
    // "e.g. " would false-hit; the next word is lowercase, so we cut later.
    const out = truncateSentence("Use it daily e.g. when working. But this tail goes past every reasonable cap at last.", 60)
    expect(out).toBe("Use it daily e.g. when working.")
  })
  it("falls back to a word-boundary ellipsis when no sentence fits", () => {
    const out = truncateSentence("just a bunch of lowercase words with no terminal punctuation anywhere in sight okay", 30)
    expect(out.endsWith("…")).toBe(true)
    expect(out.startsWith("just a bunch")).toBe(true)
  })
})

describe("mergeItems", () => {
  it("deduplicates HTTP scheme and host case without changing the article suffix", () => {
    const first = item({ url: " HTTPS://EXAMPLE.com/Article?id=AbC " })
    const duplicate = item({ url: "https://example.com/Article?id=AbC" })
    expect(mergeItems([[first], [duplicate]])).toEqual([first])
  })

  it("keeps case-sensitive fallback IDs when links are absent", () => {
    const articles = [item({ url: "", id: "RSS-AbC" }), item({ url: "", id: "rss-abc" })]
    expect(mergeItems([articles])).toEqual(articles)
  })

  it.each([
    ["https://example.com/Article", "https://example.com/article"],
    ["https://example.com/?id=AbC", "https://example.com/?id=abc"],
    ["https://example.com/#Section", "https://example.com/#section"],
  ])("keeps distinct case-sensitive links: %s and %s", (first, second) => {
    const articles = [item({ url: first }), item({ url: second })]
    expect(mergeItems([articles])).toEqual(articles)
  })

  it("dedupes by url, sorts newest first and caps", () => {
    const now = Date.now()
    const a = item({ id: "a", url: "https://x.com/a", time: now - 1000 })
    const dupA = item({ id: "a2", url: "https://x.com/a", time: now - 2000 })
    const b = item({ id: "b", url: "https://x.com/b", time: now })
    const c = item({ id: "c", url: "https://x.com/c" })
    const merged = mergeItems([[a, dupA], [b], [c]], 2)
    expect(merged).toHaveLength(2)
    expect(merged[0].id).toBe("b") // newest first
    expect(merged.map((m) => m.id)).not.toContain("a2")
  })
})

describe("retainMerge", () => {
  it("keeps distinct subscriptions for a shared article and can display another enabled source", () => {
    const story = item({ url: "https://example.org/article", source: "HN" })
    const rss = ["a", "b"].map((path) =>
      item({ url: story.url, source: "RSS", id: path, providerId: rssProviderId(`https://example.org/${path}`) }))
    const cached = mergeItems([[story], rss])
    const [article] = retainMerge(cached, [{ ...story, score: 99 }])
    expect(article.sources?.map((s) => s.providerId)).toEqual(["HN", rss[0].providerId, rss[1].providerId])
    const cfg = { ...DEFAULT_CONFIG, sources: { ...DEFAULT_CONFIG.sources, hn: false } }
    expect(preferredSource(article, cfg)).toMatchObject({ source: "RSS", id: "a", score: undefined })
    expect(article.score).toBe(99)
  })

  it("keeps all four upcoming stories when replacing 20 of 86 displayed stories", () => {
    const now = Date.now()
    const previous = Array.from({ length: 90 }, (_, i) =>
      item({ id: String(i), url: `https://example.com/${i}`, time: now - 100 + i }),
    )
    const fresh = Array.from({ length: 20 }, (_, i) => item({ url: `https://new.org/${i}`, time: now + 20 - i }))
    const history = {
      glanced: Object.fromEntries(previous.slice(4).map((it) => [it.url, now])),
    }
    const kept = retainMerge(previous, fresh, { now, history })
    expect(kept).toHaveLength(90)
    expect(kept.slice(0, 20)).toEqual(fresh)
    expect(kept.slice(-4).map((it) => it.id)).toEqual(["3", "2", "1", "0"])
    expect(kept).toContain(previous[89])
    expect(kept).not.toContain(previous[4])
  })

  it("keeps a displayed story for replay but skips it after eviction until its mark expires", () => {
    const now = Date.now()
    const story = item({ url: "https://example.org/played", time: now })
    const history = { glanced: { [story.url]: now } }
    expect(retainMerge([story], [story], { now, history })).toEqual([story])
    const upcoming = item({ url: "https://example.org/upcoming", time: now - 100 })
    expect(retainMerge([], [story, upcoming], { now, history })).toEqual([upcoming])
    expect(retainMerge([], [story], { now, history })).toEqual([])
    expect(retainMerge([], [story], { now, history: { glanced: {} } })).toEqual([story])
  })

  it("orders equal publication times by article key regardless of input order and score", () => {
    const now = Date.now()
    const a = item({ url: "https://example.org/a", time: now, score: 1 })
    const b = item({ url: "https://example.org/b", time: now, score: 99 })
    expect(retainMerge([], [b, a], { now })).toEqual([a, b])
  })

  it("refreshes the same article even when the scheme and host use different case", () => {
    const previous = item({ url: "HTTPS://EXAMPLE.com/Article", time: 100 })
    const fresh = item({ url: "https://example.com/Article", time: 200 })
    expect(retainMerge([previous], [fresh], { now: 200 })).toEqual([fresh])
  })

  it("keeps a cached article when a different case-sensitive link arrives", () => {
    const previous = item({ url: "https://example.com/?id=AbC", time: 100 })
    const fresh = item({ url: "https://example.com/?id=abc", time: 200 })
    expect(retainMerge([previous], [fresh], { now: 200 })).toEqual([fresh, previous])
  })

  it("keeps previous items alive when the fresh fetch is empty (dead channel = no empty screen)", () => {
    const now = Date.now()
    const prev = [item({ id: "p1", url: "https://x.com/p1", time: now - HOUR })]
    const out = retainMerge(prev, [], { now })
    expect(out).toHaveLength(1)
    expect(out[0].id).toBe("p1")
  })
  it("drops previous items that aged past the retention window", () => {
    const now = Date.now()
    const fresh = [item({ id: "f1", url: "https://x.com/f1", time: now })]
    const tooOld = item({ id: "old", url: "https://x.com/old", time: now - 37 * HOUR })
    const stillGood = item({ id: "good", url: "https://x.com/good", time: now - 30 * HOUR })
    const out = retainMerge([tooOld, stillGood], fresh, { now })
    expect(out.map((it) => it.id)).toEqual(["f1", "good"])
  })
  it("ages undated stories by their first fetch and protects a pinned story", () => {
    const now = Date.now()
    const noTime = item({ id: "nt", url: "https://x.com/nt", time: undefined })
    const out = retainMerge([noTime], [], { now })
    expect(out.map((it) => it.id)).toEqual(["nt"])
    const firstFetchedAt = new Map([[noTime.url, now - 37 * HOUR]])
    expect(retainMerge([noTime], [], { now, firstFetchedAt })).toEqual([])
    const protectedKeys = new Set([noTime.url])
    expect(retainMerge([noTime], [item({ time: now })], { now, firstFetchedAt, protectedKeys, cap: 1 })).toEqual([noTime])
  })
  it("fresh data wins url collisions with previous items", () => {
    const now = Date.now()
    const fresh = [item({ id: "fresh-id", url: "https://x.com/same", time: now, score: 10 })]
    const prev = [item({ id: "prev-id", url: "https://x.com/same", time: now - HOUR, score: 5 })]
    const out = retainMerge(prev, fresh, { now })
    expect(out).toHaveLength(1)
    expect(out[0].id).toBe("fresh-id")
    expect(out[0].score).toBe(10)
  })
  it("dedupes within the fresh fetch as well (same key across channels)", () => {
    const a = item({ id: "a", url: "https://x.com/a" })
    const dupA = item({ id: "dup", url: "https://x.com/a" })
    const out = retainMerge([], [a, dupA])
    expect(out).toHaveLength(1)
  })
  it("sorts newest first and respects the cap", () => {
    const now = Date.now()
    const fresh = [
      item({ id: "f1", url: "https://x.com/f1", time: now - 10 * MIN }),
      item({ id: "f2", url: "https://x.com/f2", time: now - 5 * MIN }),
    ]
    const prev = [item({ id: "p1", url: "https://x.com/p1", time: now - MIN })]
    const filler = (n: number): FeedItem[] =>
      Array.from({ length: n }, (_, i) => item({ id: `x${i}`, url: `https://x.com/x${i}`, time: now - 20 * MIN - i * MIN }))
    const out = retainMerge([...prev, ...filler(10)], fresh, { now, cap: 5 })
    expect(out).toHaveLength(5)
    expect(out.map((it) => it.id)).toEqual(["p1", "f2", "f1", "x0", "x1"])
  })
})

describe("headline", () => {
  it("renders the slim line with badge and age", () => {
    const now = Date.now()
    expect(headline(item({ title: "Hello world", time: now - 7_200_000 }))).toBe(
      "▍ [HN] Hello world · 2h",
    )
  })
  it("omits the age when unknown", () => {
    expect(headline(item({ title: "No time", time: undefined }))).toBe("▍ [HN] No time")
  })
  it("parts expose badge/title/ago separately for colored rendering", () => {
    const now = Date.now()
    const parts = headlineParts(item({ source: "GH", title: "Repo rocks", time: now - 2 * 60_000 }))
    expect(parts.badge).toBe("[GH]")
    expect(parts.title).toBe("Repo rocks")
    expect(parts.ago).toBe("2m")
    expect(parts.bar).toBe("▍")
  })
})

describe("isJunkTitle", () => {
  it("flags bare identifiers that tell the reader nothing", () => {
    expect(isJunkTitle("DeepSeek-v4.1-Flash-1017")).toBe(true)
    expect(isJunkTitle("v1.2.3")).toBe(true)
    expect(isJunkTitle("   ")).toBe(true)
    expect(isJunkTitle("")).toBe(true)
  })
  it("keeps owner/repo names and real headlines", () => {
    expect(isJunkTitle("chenglou/handwired")).toBe(false)
    expect(isJunkTitle("OpenCode 2.3 ships TUI plugins")).toBe(false)
    expect(isJunkTitle("Show HN: I built a local news ticker")).toBe(false)
  })
})

describe("dropJunk", () => {
  it("drops bare identifiers even when enrichment added context", () => {
    const junk = item({ title: "DeepSeek-v4.1-Flash-1017", context: "rescued by meta description" })
    const repo = item({ title: "chenglou/handwired", context: "Turn JS into hardware." })
    const bareRepo = item({ title: "someone/somerepo" })
    const clean = item({ title: "Real headline with words" })
    const kept = dropJunk([junk, repo, bareRepo, clean])
    expect(kept.map((k) => k.id)).toEqual([repo.id, bareRepo.id, clean.id])
  })
})

describe("dropNonEnglish", () => {
  it("keeps English items, including accented and emoji-touched ones", () => {
    const kept = [
      item({ title: "Python jettisons the native JIT, at least for now" }),
      item({ title: "The café test — how Müller ships code 🔧", context: "A deep dive with proofs" }),
      item({ title: "Resolving the Ω(n) bound in practice" }),
    ]
    expect(dropNonEnglish(kept).map((k) => k.id)).toEqual(kept.map((k) => k.id))
  })
  it("drops items whose title or context carries a non-English script", () => {
    const foreign = [
      item({ title: "卸掉国产安卓手机系统里的广告" }),
      item({ title: "rddmwddr/android-ad-cleaner", context: "卸掉国产安卓手机系统里的广告、热搜、资讯推荐和营销" }),
      item({ title: "smithjohn/tonjiang-lab", context: "Free interactive 3D science lessons for high school 铜匠实验" }),
      item({ title: "Привет мир from the systems feed" }),
      item({ title: "한국 개발자 시스템 정리" }),
      item({ title: "واجهة المستخدم للمطورين today" }),
      item({ title: "यह एक सिस्टम पोस्ट है" }),
    ]
    expect(dropNonEnglish(foreign)).toEqual([])
  })
  it("caps: a CJK glyph in either field kills the line even with one letter titles", () => {
    expect(hasForeignScript("café")).toBe(false)
    expect(hasForeignScript("铜")).toBe(true)
    expect(hasForeignScript("clean", "still clean")).toBe(false)
    expect(hasForeignScript("clean", "广告 inside")).toBe(true)
  })
})

describe("isContextDuplicate", () => {
  it("flags context that just repeats the headline", () => {
    expect(isContextDuplicate("Super Intelligence", "Super Intelligence")).toBe(true)
    expect(isContextDuplicate("Super Intelligence", "super  intelligence")).toBe(true)
    expect(isContextDuplicate("A long enough headline here", "A long enough headline here plus more")).toBe(true)
  })
  it("keeps context that adds real information", () => {
    expect(
      isContextDuplicate("DeepSeek: DeepSeek v4.1 Flash 1017", "DeepSeek V4.1 Flash 1017 is the October 17 snapshot."),
    ).toBe(false)
    expect(isContextDuplicate("Super Intelligence", "Explore the initiatives behind it")).toBe(false)
  })
  it("ignores tiny headlines (prefix rule needs substance)", () => {
    expect(isContextDuplicate("Wow", "Wow and more")).toBe(false)
  })
})

describe("html helpers", () => {
  it("decodeEntities handles named, decimal and hex entities", () => {
    expect(decodeEntities("Tom &amp; Jerry&#39;s &#x27;quote&#x27;")).toBe("Tom & Jerry's 'quote'")
    expect(decodeEntities("a&nbsp;b")).toBe("a b")
  })
  it("stripHtmlTags removes tags and collapses whitespace", () => {
    expect(stripHtmlTags("<p>Hello <i>world</i></p>\n  next")).toBe("Hello world next")
  })
})

describe("llm story helpers", () => {
  it("buildStoryPrompt feeds the LLM the metadata we already have, no research", () => {
    const story = buildStoryPrompt(
      item({ title: "Big release", context: "Some description", score: 2944, url: "https://example.com/x" }),
    )
    expect(story).toContain("Headline: Big release")
    expect(story).toContain("Description: Some description")
    expect(story).toContain("Score: 2944")
    expect(story).toContain("Link: https://example.com/x")
    expect(story).toContain("no web research")
    const bare = buildStoryPrompt(item({ title: "Thin", url: "https://example.com/y" }))
    expect(bare).toContain("Description: (none)")
    expect(bare).not.toContain("Score:")
  })
  it("v2 prompt bans the guess-clause and mandates the NEEDS_MORE handshake", () => {
    const story = buildStoryPrompt(item({ title: "T", context: "D", url: "https://example.com/z" }))
    expect(story).not.toContain("most likely refers to")
    expect(story).toContain(NEEDS_MORE)
  })
  it("isNeedsMoreReply detects the handshake and nothing else", () => {
    expect(isNeedsMoreReply("NEEDS_MORE")).toBe(true)
    expect(isNeedsMoreReply("  NEEDS MORE ")).toBe(true)
    expect(isNeedsMoreReply('"Needs-more."')).toBe(true)
    expect(isNeedsMoreReply("needs more — the description does not say enough")).toBe(true)
    expect(isNeedsMoreReply("OpenBSD 8.0 ships today.")).toBe(false)
    expect(isNeedsMoreReply("")).toBe(false)
  })
  it("isStoryable is the pre-model gate: real description only, no echoes", () => {
    const tooShort = item({ title: "Real headline about things", context: "Tiny blurb." })
    const echo = item({ title: "Super Intelligence", context: "Super Intelligence" })
    const ok = item({
      title: "Real headline about things",
      context:
        "A full page description that carries actual information about the release and its contents for devs.",
    })
    expect(isStoryable(tooShort)).toBe(false)
    expect(isStoryable(echo)).toBe(false)
    expect(isStoryable({ ...item({ title: "Real headline" }) })).toBe(false) // no context at all
    expect(isStoryable(ok)).toBe(true)
  })
  it("cleanStory collapses to flowing prose, strips quotes", () => {
    expect(cleanStory('  "A clean\n multi-line  story." ')).toBe("A clean multi-line story.")
  })
  it("cleanStory never cuts mid-word: ends at a complete sentence when long", () => {
    const raw = "First sentence here. Second sentence also fine here. Third sentence would spill well past the little cap we set."
    expect(cleanStory(raw, 60)).toBe("First sentence here. Second sentence also fine here.")
  })
  it("cleanStory keeps the whole cut when it already ends on sentence punctuation", () => {
    const raw = `${"Short sentence. ".repeat(3).trim()} Exactly fifty ends here.`
    const out = cleanStory(raw, raw.length)
    expect(out).toBe(raw)
  })
  it("cleanStory falls back to a word-boundary cut with ellipsis when no sentence fits", () => {
    const out = cleanStory("word ".repeat(100), 50)
    expect(out.endsWith("…")).toBe(true)
    expect(out.startsWith("word ")).toBe(true)
  })
  it("isFreeTierGate detects the free-tier refusal message", () => {
    expect(isFreeTierGate("OpenCode's free tier can only be used from within OpenCode.")).toBe(true)
    expect(isFreeTierGate("HTTP 429 for https://example.com")).toBe(false)
  })
})

describe("linkLabel", () => {
  it("shows the full source when it fits the width (queries kept)", () => {
    expect(linkLabel("https://news.ycombinator.com/item?id=50130570", 100)).toBe(
      "news.ycombinator.com/item?id=50130570",
    )
    expect(linkLabel("https://github.com/owner/repo", 100)).toBe("github.com/owner/repo")
    // No width budget at all → never cut.
    expect(linkLabel("https://news.ycombinator.com/item?id=50130570")).toBe(
      "news.ycombinator.com/item?id=50130570",
    )
  })
  it("keeps host + last segment and marks the skipped middle", () => {
    expect(linkLabel("https://github.com/onehumanbeing/esp32-iphone-agent", 40)).toBe(
      "github.com/…/esp32-iphone-agent",
    )
  })
  it("true full-line slugs fall back to a clean end-ellipsis", () => {
    const out = linkLabel("https://example.com/a/very-long-segment-name-here", 30)
    expect(out.length).toBeLessThanOrEqual(30)
    expect(out.endsWith("…")).toBe(true)
  })
  it("single-segment and malformed urls stay safe", () => {
    expect(linkLabel("not a url")).toBe("not a url")
    expect(linkLabel("not a url", 6)).toBe("not a…")
    const single = linkLabel("https://example.com/oneverylongpathwithoutslashes", 20)
    expect(single.length).toBeLessThanOrEqual(20)
    expect(single.endsWith("…")).toBe(true)
  })
})

describe("formatMeta (ticker card meta tail)", () => {
  it("joins points and age, points first like the reader; caps 1k+", () => {
    expect(formatMeta(4000, 0)).toBe("▲ 4.0k")
    expect(formatMeta(999, 0)).toBe("▲ 999")
    expect(formatMeta(1240, 0)).toBe("▲ 1.2k")
    expect(formatMeta(123, Date.now())).toBe("▲ 123 · now")
  })
  it("hides unknown or junk halves, empty when nothing is known", () => {
    expect(formatMeta(0, 0)).toBe("")
    expect(formatMeta(-5, 0)).toBe("")
    expect(formatMeta(undefined, 0)).toBe("")
  })
})

describe("formatDividerLine (new stories divider line)", () => {
  it("when count is 0 or negative, displays '↑ 0 new reads' preserving label and key shortcut", () => {
    const res = formatDividerLine(80, 0)
    expect(res.label).toBe("↑ 0 new reads")
    expect(res.key).toBe("ctrl+o")
    expect(res.cmd).toBe("/feed")
    expect(res.text).toContain("↑ 0 new reads")
    expect(res.text).toContain("ctrl+o open · /feed all")

    const neg = formatDividerLine(80, -1)
    expect(neg.label).toBe("↑ 0 new reads")
    expect(neg.key).toBe("ctrl+o")
  })

  it("shows real unread count '↑ {N} new reads' when closed (default) without hardcoding", () => {
    const r5 = formatDividerLine(80, 5)
    expect(r5.label).toBe("↑ 5 new reads")
    expect(r5.text).toContain("↑ 5 new reads")

    const r16 = formatDividerLine(80, 16)
    expect(r16.label).toBe("↑ 16 new reads")
    expect(r16.text).toContain("↑ 16 new reads")

    const r42 = formatDividerLine(80, 42)
    expect(r42.label).toBe("↑ 42 new reads")
    expect(r42.text).toContain("↑ 42 new reads")
  })

  it("shows 'ctrl+o close' with ↓ arrow when open is true and 'ctrl+o open' with ↑ arrow when closed", () => {
    const rOpen = formatDividerLine(80, 16, true)
    expect(rOpen.label).toBe("↓ 16 new reads")
    expect(rOpen.keySuffix).toBe(" close")
    expect(rOpen.text).toContain("↓ 16 new reads")
    expect(rOpen.text).toContain("ctrl+o close · /feed all")

    const rClosed = formatDividerLine(80, 16, false)
    expect(rClosed.label).toBe("↑ 16 new reads")
    expect(rClosed.keySuffix).toBe(" open")
    expect(rClosed.text).toContain("↑ 16 new reads")
    expect(rClosed.text).toContain("ctrl+o open · /feed all")
  })

  it("caps count above 99 as '99+ new reads'", () => {
    const r100 = formatDividerLine(80, 100)
    expect(r100.label).toBe("↑ 99+ new reads")
    expect(r100.text).toContain("↑ 99+ new reads")

    const r150Open = formatDividerLine(80, 150, true)
    expect(r150Open.label).toBe("↓ 99+ new reads")
    expect(r150Open.text).toContain("↓ 99+ new reads")
  })

  it("picks Wide layout on wide terminals (─── ↑ {N} new reads ───────── ctrl+o open · /feed all ───)", () => {
    const res = formatDividerLine(80, 16)
    expect(res.layout).toBe("wide")
    expect(res.left).toBe("─── ")
    expect(res.label).toBe("↑ 16 new reads")
    expect(res.key).toBe("ctrl+o")
    expect(res.cmd).toBe("/feed")
    expect(res.right).toBe(" ───")
    expect(res.text).toMatch(/^─── ↑ 16 new reads ─+ ctrl\+o open · \/feed all ───$/)
    expect(res.text.length).toBe(80)
  })

  it("shrinks the middle line first as width tightens in Wide layout", () => {
    const r100 = formatDividerLine(100, 16)
    const r80 = formatDividerLine(80, 16)
    const r65 = formatDividerLine(65, 16)
    expect(r100.layout).toBe("wide")
    expect(r80.layout).toBe("wide")
    expect(r65.layout).toBe("wide")
    expect(r100.middle.length).toBeGreaterThan(r80.middle.length)
    expect(r80.middle.length).toBeGreaterThan(r65.middle.length)
    expect(r100.text.length).toBe(100)
    expect(r80.text.length).toBe(80)
    expect(r65.text.length).toBe(65)
  })

  it("drops '/feed all' when width narrows past wide threshold", () => {
    const res = formatDividerLine(45, 16)
    expect(res.cmd).toBe("")
    expect(res.keySuffix).toBe(" open")
    expect(res.label).toBe("↑ 16 new reads")
    expect(res.text).toContain("ctrl+o open")
    expect(res.text).not.toContain("/feed")
    expect(res.text.length).toBe(45)
  })

  it("drops the words 'reads' and 'open' when width narrows further", () => {
    const res = formatDividerLine(30, 16)
    expect(res.label).toBe("↑ 16 new")
    expect(res.key).toBe("ctrl+o")
    expect(res.keySuffix).toBe("")
    expect(res.text).not.toContain("reads")
    expect(res.text).not.toContain("open")
    expect(res.text.length).toBe(30)
  })

  it("drops side bits and middle dashes in Narrow layout (↑ {N} new  ctrl+o)", () => {
    const res = formatDividerLine(18, 16)
    expect(res.layout).toBe("narrow")
    expect(res.left).toBe("")
    expect(res.right).toBe("")
    expect(res.label).toBe("↑ 16 new")
    expect(res.key).toBe("ctrl+o")
    expect(res.text.length).toBe(18)
    expect(res.text).toContain("↑ 16 new")
    expect(res.text).toContain("ctrl+o")
  })

  it("drops the word 'new' before dropping ctrl+o when space is tight (↑ {N}  ctrl+o)", () => {
    const res = formatDividerLine(12, 16)
    expect(res.layout).toBe("words-dropped")
    expect(res.label).toBe("↑ 16")
    expect(res.key).toBe("ctrl+o")
    expect(res.text).not.toContain("new")
    expect(res.text).toContain("ctrl+o")
    expect(res.text.length).toBe(12)
  })

  it("keeps ctrl+o until the very last layout (Very narrow: ↑ {N})", () => {
    const res = formatDividerLine(6, 16)
    expect(res.layout).toBe("very-narrow")
    expect(res.label).toBe("↑ 16")
    expect(res.key).toBe("")
    expect(res.text).toBe("↑ 16")
    expect(res.text.length).toBeLessThanOrEqual(6)
  })

  it("supports custom glyphs if specified (e.g. arrow mode for below-prompt statuslines)", () => {
    const custom = formatDividerLine(80, 10, false, { closed: "▲", open: "▼" })
    expect(custom.label).toBe("▲ 10 new")
    const customOpen = formatDividerLine(80, 10, true, { closed: "▲", open: "▼" })
    expect(customOpen.label).toBe("▼ 10 new")
  })

  it("BELOW_PROMPT_DIVIDER_GLYPHS flips arrow direction for statuslines below input (↓ when closed, ↑ when open)", () => {
    const closed = formatDividerLine(80, 5, false, BELOW_PROMPT_DIVIDER_GLYPHS, "ctrl+n")
    expect(closed.label).toBe("↓ 5 new")
    expect(closed.key).toBe("ctrl+n")
    expect(closed.text).toContain("↓ 5 new")
    expect(closed.text).toContain("ctrl+n")

    const open = formatDividerLine(80, 5, true, BELOW_PROMPT_DIVIDER_GLYPHS, "ctrl+n")
    expect(open.label).toBe("↑ 5 new")
    expect(open.key).toBe("ctrl+n")
    expect(open.text).toContain("↑ 5 new")
    expect(open.text).toContain("ctrl+n")
  })

  it("never wraps onto a second row across widths from 1 to 200", () => {
    for (const open of [false, true]) {
      for (const count of [0, 1, 16, 99, 120]) {
        for (let w = 1; w <= 200; w++) {
          const res = formatDividerLine(w, count, open)
          expect(res.text).not.toContain("\n")
          expect(res.text.length).toBeLessThanOrEqual(w)
          const segLen =
            (res.left || "").length +
            (res.label || "").length +
            (res.middle || "").length +
            (res.key || "").length +
            (res.keySuffix || "").length +
            (res.sep || "").length +
            (res.cmd || "").length +
            (res.cmdSuffix || "").length +
            (res.right || "").length
          expect(segLen).toBeLessThanOrEqual(w)
        }
      }
    }
  })
})
