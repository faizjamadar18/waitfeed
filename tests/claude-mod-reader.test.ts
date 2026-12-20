import { describe, expect, it, vi } from "vitest"
import { emptyReaderState, itemKey } from "../packages/waitfeed/core/reader-state"
import { badgeColor } from "../packages/waitfeed/core/ticker"
import { agyHeadlineRows, paintAgyRows } from "../packages/waitfeed/core/agy"
import type { FeedItem } from "../packages/waitfeed/core/types"

type Hook = (api: unknown, event: unknown, next: (event: unknown) => unknown) => Promise<unknown>
type Node = { kind: string; props: Record<string, unknown> }

/** Exercise the shipped register entry point, replacing only the host boundary.
 * No source extraction, private-function exports or real user files. */
async function reader(items: FeedItem[], ledger = emptyReaderState(), sources = {}, backend = false, os = "") {
  vi.resetModules()
  const { register } = await import("../packages/waitfeed/claude-mod/hooks/register.js")
  const handlers = new Map<string, Hook>()
  register((event: string, matcherOrHook: Record<string, string> | Hook, hook?: Hook) => {
    const matcher = typeof matcherOrHook === "function" ? {} : matcherOrHook
    const handler = typeof matcherOrHook === "function" ? matcherOrHook : hook!
    handlers.set(event + (matcher.component ?? matcher.command ?? ""), handler)
    return { catch() {} }
  })
  const root = "/fixture-home/.config/waitfeed"
  const files = new Map([
    [root + "/config.json", JSON.stringify({ sources, backend })],
    [root + "/cache.json", JSON.stringify({ items })],
    [root + "/reader-state.json", JSON.stringify(ledger)],
  ])
  const component = (kind: string) => (props: Record<string, unknown>): Node => ({ kind, props })
  let tick!: () => Promise<void>
  const api = {
    env: { get: async (name: string) => name === "HOME" ? "/fixture-home" : name === "OS" ? os : "" },
    fs: {
      read: async (path: string) => files.get(path) ?? "",
    },
    command: { register: async () => {} },
    clock: { every(_: number, callback: typeof tick) { tick = callback } },
    process: { run: vi.fn(async (_args: string[], _opts?: { stdin: string }) => ({ exitCode: 0, stdout: JSON.stringify({ current: items[1], nextAt: Date.now() + 20_000, pid: 123 }) })) },
    ui: {
      resolve: () => ({ Box: component("Box"), Text: component("Text"), Button: component("Button"), Link: component("Link") }),
      invalidate() {},
      open: async () => {},
      toast: vi.fn(async () => {}),
    },
  }
  await handlers.get("session.start")!(api, {}, () => ({}))
  return {
    async draw() {
      const tree = await handlers.get("ui.renderPane")!(api, { requestId: "waitfeed" }, () => ({})) as Node
      return tree.props.children as Node[]
    },
    run: api.process.run,
    toast: api.ui.toast,
    tick,
    open: () => handlers.get("command.runfeed")!(api, {}, () => ({})),
    toggle: () => handlers.get("command.runwaitfeed")!(api, {}, () => ({})),
    end: () => handlers.get("session.end")!(api, {}, () => ({})),
    footer: (isWorking: boolean, maxRows = 5, text = "") => handlers.get("ui.renderStatusLine")!(api, { props: { isWorking, columns: 90, maxRows, text } }, () => text ? { kind: "Text", props: { children: [text] } } : {}),

  }
}

const article = (url: string, title: string): FeedItem => ({ id: title, source: "HN", title, url })

it.each([
  ["TechCrunch", "#2DD4BF", "45;212;191"],
  ["The Verge", "#FACC15", "250;204;21"],
])("keeps the %s ticker accent consistent across all four hosts", async (source, hex, rgb) => {
  const story = { ...article("https://example.org/news", "Headline"), source }
  const pane = await reader([article("https://example.org/old", "Old"), story], emptyReaderState(),
    { techcrunch: true, theverge: true }, true)
  await pane.footer(true)
  await pane.tick()
  const footer = await pane.footer(true) as Node
  const [row] = footer.props.children as Node[]
  const [heading] = row.props.children as Node[]
  const [badge, title] = heading.props.children as Node[]
  expect(badgeColor(source)).toBe(hex) // OpenCode and Codex
  expect(badge.props).toMatchObject({ color: hex, children: [`▍ [${source}] `] })
  expect(title.props.color).toBeUndefined()
  expect(paintAgyRows(agyHeadlineRows(story))[0]).toBe(`\x1b[38;2;${rgb}m▍ [${source}] \x1b[0mHeadline`)
})

it("shares the footer with existing status text and fits small terminals", async () => {
  const item = { ...article("https://example.org/news", "News"), context: "Story detail", score: 42 }
  const pane = await reader([item, item])
  await pane.footer(true)
  await pane.tick()
  const card = await pane.footer(true, 4, "model") as Node
  const [heading, detail, link, status] = card.props.children as Node[]
  expect(heading.props.justifyContent).toBe("space-between")
  expect(JSON.stringify(heading)).toContain("▲ 42")
  expect(detail.props).toMatchObject({ color: "#858585", maxLines: 1, children: ["   Story detail"] })
  expect((heading.props.children as Node[])[1].props.color).toBe(detail.props.color)
  expect(link.props.color).toBe(detail.props.color)
  expect(JSON.stringify(link)).toContain(item.url)
  expect(status.props.children).toEqual(["model"])
  expect(JSON.stringify(await pane.footer(true, 2))).not.toContain("Story detail")
  expect(JSON.stringify(await pane.footer(true, 2))).toContain(item.url)
  expect(JSON.stringify(await pane.footer(true, 1))).toContain("News")
  expect(await pane.footer(true, 0)).toEqual({})
  expect(await pane.footer(false)).toEqual({})
})

it("uses the spare footer rows to wrap the description without displacing the link", async () => {
  const context = "A longer description that needs room to wrap. ".repeat(5).trim()
  const story = { ...article("https://example.org/story", "Headline"), context }
  const pane = await reader([story, story])
  await pane.footer(true)
  await pane.tick()
  for (const rows of [5, 4, 3]) {
    const card = await pane.footer(true, rows) as Node
    const [, detail, link] = card.props.children as Node[]
    expect(detail.props).toMatchObject({ maxLines: rows - 2, children: ["   " + context] })
    expect(JSON.stringify(link)).toContain(story.url)
  }
})

describe("Claude reader shares URL identity with the core", () => {
  it("shows another session's active article while idle and passes the whole URL directly to Windows", async () => {
    const seen = article("https://example.org/old", "Old")
    const playing = article("https://example.org/current?a=1&b=2#section", "Current")
    const upcoming = article("https://example.org/next", "Next")
    const pane = await reader([seen, playing, upcoming], { glanced: { [seen.url]: Date.now() } }, {}, true, "Windows_NT")
    await pane.open()
    expect(JSON.parse(pane.run.mock.calls[0][1]!.stdin).state).toBe("idle")
    const buttons = (await pane.draw()).filter(row => row.kind === "Button")
    expect(buttons.map(row => row.props.key)).toEqual(["now-0", "up-0", "sn-0"])
    const open = buttons[0].props.onPress as () => Promise<void>
    await open()
    expect(pane.run).toHaveBeenLastCalledWith(["rundll32", "url.dll,FileProtocolHandler", playing.url])
    pane.run.mockRejectedValueOnce(new Error("No browser"))
    await open()
    expect(pane.run).toHaveBeenCalledTimes(3)
    expect(pane.toast).toHaveBeenCalledOnce()
  })

  it("pauses a hidden session and opens the backend reader without resuming playback", async () => {
    const [seen, current, next] = ["seen", "current", "next"].map(id => article("https://example.org/" + id, id))
    const pane = await reader([seen, current, next], { glanced: { [seen.url]: Date.now() } }, {}, true)
    await pane.footer(true)
    await pane.tick()
    expect(JSON.stringify(await pane.footer(true))).toContain(current.url)
    await pane.toggle()
    expect(await pane.footer(true)).toEqual({})
    await pane.tick()
    await pane.open()
    const buttons = (await pane.draw()).filter(row => row.kind === "Button")
    expect(buttons.map(row => row.props.key)).toEqual(["now-0", "up-0", "sn-0"])
    await pane.toggle()
    await pane.footer(true)
    await pane.tick()
    expect(JSON.stringify(await pane.footer(true))).toContain(current.url)
    expect(pane.run.mock.calls.map(([, options]) => JSON.parse(options!.stdin).state))
      .toEqual(["working", "idle", "idle", "working"])
  })

  it("shows only selected backend publishers in the reader and footer", async () => {
    const stories = [
      { ...article("https://example.org/tc", "First"), source: "TechCrunch" },
      { ...article("https://example.org/verge", "Second"), source: "The Verge" },
    ]
    const pane = await reader(stories, emptyReaderState(), { theverge: true }, true)
    await pane.footer(true)
    await pane.tick()
    expect(JSON.stringify(await pane.footer(true))).toContain("Second")
    const rows = JSON.stringify(await pane.draw())
    expect(rows).toContain("Second")
    expect(rows).not.toContain("First")
    const local = await reader(stories, emptyReaderState(), { theverge: true })
    expect(JSON.stringify(await local.draw())).not.toContain("Second")
  })

  it("filters stale personal cards from the footer and reader while keeping public copies", async () => {
    const retired = { ...article("https://example.org/old", "Retired"), source: "RSS" }
    const shared = { ...retired, url: "https://example.org/shared", title: "Shared", sources: [
      { providerId: "RSS:old", source: "RSS", id: "old" },
      { providerId: "HN", source: "HN", id: "public" },
    ] }
    const pane = await reader([shared, retired])
    await pane.footer(true)
    await pane.tick()
    expect(await pane.footer(true)).toEqual({})
    const rows = JSON.stringify(await pane.draw())
    expect(rows).not.toContain("Retired")
    expect(rows).toContain("[HN]")
    const disabled = await reader([shared], emptyReaderState(), { hn: false })
    expect(JSON.stringify(await disabled.draw())).not.toContain("Shared")
  })

  it.each([
    ["https://example.com/Article", "https://example.com/article"],
    ["https://example.com/?id=AbC", "https://example.com/?id=abc"],
  ])("respects a display mark without hiding %s's distinct neighbor", async (firstURL, secondURL) => {
    const first = article(firstURL, "First")
    const second = article(secondURL, "Second")
    const state = { glanced: { [itemKey(first)]: Date.now() } }
    const pane = await reader([first, second], state)
    const rows = await pane.draw()
    const buttons = rows.filter((row) => row.kind === "Button")
    expect(buttons.map((row) => row.props.key)).toEqual(["up-0", "sn-0"])
  })

  it("opening a link leaves upcoming articles in place", async () => {
    const first = article("HTTPS://EXAMPLE.com/Article?id=AbC", "First")
    const second = article("https://example.com/article?id=abc", "Second")
    const pane = await reader([first, second])
    const button = (await pane.draw()).find((row) => row.kind === "Button")!
    await (button.props.onPress as () => Promise<void>)()
    expect(pane.run).toHaveBeenCalledTimes(1)
    expect(pane.run).toHaveBeenCalledWith(["open", first.url])
    const buttons = (await pane.draw()).filter((row) => row.kind === "Button")
    expect(buttons.map((row) => row.props.key)).toEqual(["up-0", "up-1"])
  })

  it("keeps the footer empty when the daemon has no more stories", async () => {
    const pane = await reader([article("https://example.com/First", "First")])
    pane.run.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ current: null, nextAt: null }) })
    await pane.footer(true)
    await pane.tick()
    expect(await pane.footer(true)).toEqual({})
  })

  it("joins the shared card, reports changes and never advances it on redraw", async () => {
    const first = article("https://example.com/First", "First")
    const story = { ...article("https://example.com/News", "News"), score: 321 }
    const pane = await reader([first, story])
    expect(JSON.stringify(await pane.footer(true))).not.toContain("First")
    await pane.tick()
    expect(JSON.stringify(await pane.footer(true))).toContain("321")
    await pane.footer(true)
    const rows = (await pane.draw()).filter(row => row.kind === "Button")
    expect(rows.map(row => row.props.key)).toEqual(["now-0", "up-0"])
    await pane.footer(false)
    await pane.tick()
    await pane.footer(true)
    await pane.tick()
    await pane.end()
    const reports = pane.run.mock.calls.map(([args, options]) => {
      expect(args[2]).toBe("--session")
      return JSON.parse(options!.stdin)
    })
    expect(reports.map(r => r.state)).toEqual(["working", "idle", "working", "closed"])
    expect(new Set(reports.map(r => r.id)).size).toBe(1)
  })
})
