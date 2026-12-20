// WaitFeed — Claude Code mod: news while your agent works.
//
// Claude Code 2.1.353 exposes the terminal StatusLine below the prompt.
// The mod observes isWorking, draws the daemon's current story and keeps
// Ctrl+N and /feed in Chat. Files, processes and timers use the mods API.
//
// The pane is a sticky-cursor list, built on the mods events the build's
// type declarations (claude-code.d.ts, the 2.1.277 copy on GitHub) name:
// arrows and the wheel raise `ui.scroll` over the pane (origin person, by
// ±1 for an arrow, `pointer` only on wheel ticks, and only while the
// window still has rows to move). The ui.scroll hook below consumes
// those, walks the focus ring one pressable row per step with $.ui.focus,
// and slides the window FOR the cursor least-wise with $.ui.scroll
// (block: 'nearest' — not at all when it already shows). PageUp, PageDown,
// Home and End ride next(e) and keep their documented job. Every draw is
// one line per headline, so the ring, the window rows and the press rows
// count the same rows.

const PANE = 'waitfeed'
const CHECK_MS = 500
const HEARTBEAT_MS = 5_000
const PANE_MAX_ROWS = 100
const MARK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

// Module state — renders READ these; history updates after refresh or a completed display.
let cacheItems = []
let newsConfig = null
let seen = {}
const instance = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
let current = null
let active = false
let reported = false
let paneOpen = false
let inFlight = false
let nextCheck = 0
// The cursor: where the focus ring sits, starting (and resuming a fresh
// open) on the first UPCOMING row; and the Button keys in pane draw
// order, refilled at every render of our pane.
let ringKey = 'up-0'
let rowKeys = []
// The footer card's own show/hide, flipped by ctrl+n through /waitfeed. It lives
// in this session only; the shared `newsMode` switch still works from any host.
let cardHidden = false

/** Mirror core/item-key.ts without imports: only the HTTP scheme and host
 * ignore case; credentials, path, query, fragment and fallback ID do not. */
function itemKeyOf(it) {
  const value = String((it.url || it.id) || '').trim()
  return value.replace(/^(https?:\/\/)([^/?#]*)/i, (_match, scheme, authority) => {
    const hostStart = authority.lastIndexOf('@') + 1
    return scheme.toLowerCase() + authority.slice(0, hostStart) + authority.slice(hostStart).toLowerCase()
  })
}

/** "2h" — the age suffix shared with the other hosts' rows. */
function agoOf(ms) {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  if (m < 60) return m + 'm'
  const h = Math.floor(m / 60)
  if (h < 24) return h + 'h'
  return Math.floor(h / 24) + 'd'
}

function metaOf(it) {
  const bits = []
  if (it.score) bits.push('▲ ' + it.score)
  if (it.time) bits.push(agoOf(it.time))
  return bits.join(' · ')
}

/** Only a completed ticker display places a story in SEEN. */
function groupItems(items, playing) {
  const seenPile = []
  const upcoming = []
  for (const it of items) {
    const key = itemKeyOf(it)
    if (playing && key === itemKeyOf(playing)) continue
    const at = seen[key] || 0
    if (at > 0) seenPile.push({ it, at })
    else upcoming.push(it)
  }
  seenPile.sort((a, b) => b.at - a.at)
  return { seen: seenPile.map((s) => s.it), upcoming }
}

/** The Button key one cursor step up or down from the ring, in pane draw
 * order. Where the ring's own row left the draw (a refresh reshaped the
 * piles), a down reseats on the first drawn row and an up stays put. */
function neighborRowKey(dir) {
  let at = rowKeys.indexOf(ringKey)
  if (at < 0) at = dir > 0 ? -1 : 0
  return rowKeys[at + dir] || null
}

/** `$.fs.read` resolves to the file's text; tolerate a wrapped shape too. */
async function parseFile($, path) {
  const out = await $.fs.read(path)
  const text = typeof out === 'string' ? out : String((out && out.text) || '')
  if (!text.trim()) return null
  return JSON.parse(text)
}

/** The shared dir every host anchors at: home + /.config/waitfeed — never a
 * cwd (the mod may run from any project on this machine). */
async function homeDir($) {
  const winHome = await $.env.get('USERPROFILE')
  const home = winHome || (await $.env.get('HOME')) || ''
  return home.replace(/\\/g, '/')
}

/** Re-read the shared cache + ledger. Any failure keeps the previous state:
 * the cache is only ever written by the fetch pipeline, never here. */
async function refresh($) {
  const dir = (await homeDir($)) + '/.config/waitfeed'
  let data = null
  try {
    data = await parseFile($, dir + '/cache.json')
  } catch {
    data = null
  }
  cacheItems = Array.isArray(data && data.items) ? data.items.filter((it) => it && it.title) : []
  let cfg = null
  try {
    cfg = await parseFile($, dir + '/config.json')
  } catch {
    cfg = null
  }
  newsConfig = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : null
  let ledger = null
  try {
    ledger = await parseFile($, dir + '/reader-state.json')
  } catch {
    ledger = null
  }
  seen = {}
  const floor = Date.now() - MARK_MAX_AGE_MS
  for (const [key, at] of Object.entries(ledger?.glanced || {})) {
    if (at > floor) seen[key] = at
  }
}

// Only a transition, heartbeat or shared deadline starts a helper. The timer
// can check cheaply without spawning a process on every screen redraw.
async function report($, state) {
  try {
    const helper = (await homeDir($)) + '/.claude/waitfeed/dist/scheduler.mjs'
    const stdin = JSON.stringify({ host: 'claude', id: instance, state })
    const result = await $.process.run(['node', helper, '--session'], {
      stdin, timeoutMs: state === 'closed' ? 1000 : 4000,
    })
    if (state === 'closed') return
    if (result.exitCode !== 0) throw new Error('WaitFeed helper failed')
    const reply = JSON.parse(result.stdout)
    current = reply.current || null
    if (reply.nextAt) nextCheck = Math.min(nextCheck, reply.nextAt)
  } catch {
    // Undefined enables offline fallback. Null means the daemon is out of stories.
    if (!current) current = undefined
  }
}

/** Give the browser one complete URL, including query parameters. Keep
 * shell metacharacters out of command interpreters even on launch failure. */
async function openLink($, url) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Invalid story link')
  const os = await $.env.get('OS')
  if (os === 'Windows_NT') {
    const result = await $.process.run(['rundll32', 'url.dll,FileProtocolHandler', url])
    if (result.exitCode !== 0) throw new Error('Browser launch failed')
    return
  }
  try {
    await $.process.run(['open', url])
  } catch {
    await $.process.run(['xdg-open', url])
  }
}

// Claude maps OpenCode's #7d8590 to cyan (ANSI 109) in 256-color terminals.
// Keep the same brightness with a neutral gray that survives that conversion.
const BAR = '▍'
const MUTED = '#858585'
const CHANNEL_COLOR = {
  HN: '#ff6600', // HN orange
  GH: '#3fb950', // GitHub green
  DEV: '#8a63f4', // Dev.to violet
  REDDIT: '#e36ba0', // Reddit pink
  'R/PROG': '#e36ba0', // Reddit channel alias
  TechCrunch: '#2DD4BF',
  'The Verge': '#FACC15',
}

/** Mirrors channelForSource in core/config.ts. */
function channelKeyOf(source) {
  if (source === 'HN') return 'hn'
  if (source === 'DEV') return 'devto'
  if (source === 'GH') return 'github'
  if (source === 'REDDIT' || source === 'R/PROG') return 'reddit'
  return undefined
}

/** The mod cannot import core/ticker.ts. Apply its source rule in both views. */
function visibleStory(it) {
  if (!it) return undefined
  const choices = newsConfig?.sources
  const enabled = (entry) => {
    if (entry.source === 'TechCrunch') return newsConfig?.backend === true && choices?.techcrunch === true
    if (entry.source === 'The Verge') return newsConfig?.backend === true && choices?.theverge === true
    const key = channelKeyOf(entry.source)
    return key !== undefined && choices?.[key] !== false
  }
  const match = Array.isArray(it.sources) && it.sources.find(enabled)
  if (match) return { ...it, ...match, score: match.score }
  return enabled(it) ? it : undefined
}

/** The effective newsMode for this host (core/config.ts getHostNewsMode): the
 * per-host override wins, the shared mode is the fallback, `auto` the
 * default. Only `hide` silences the card mid-run. */
function newsModeOf(cfg) {
  const modes = cfg && cfg.newsModes && typeof cfg.newsModes === 'object' ? cfg.newsModes : null
  const host = modes ? modes.claude : undefined
  if (host === 'auto' || host === 'show' || host === 'hide') return host
  const shared = cfg ? cfg.newsMode : undefined
  if (shared === 'auto' || shared === 'show' || shared === 'hide') return shared
  return 'auto'
}

/** "▲ 4.0k · 2h" — the shared ticker meta (core/ticker.ts formatMeta): points
 * first, age second, either half optional. */
function tickerMeta(it) {
  const bits = []
  const score = it.score
  if (typeof score === 'number' && score > 0) {
    bits.push('▲ ' + (score > 999 ? (score / 1000).toFixed(1) + 'k' : String(score)))
  }
  const at = it.time
  if (at) {
    const s = Math.max(0, Math.floor((Date.now() - at) / 1000))
    if (s < 60) bits.push('now')
    else if (s < 3600) bits.push(Math.floor(s / 60) + 'm')
    else if (s < 86400) bits.push(Math.floor(s / 3600) + 'h')
    else bits.push(Math.floor(s / 86400) + 'd')
  }
  return bits.join(' · ')
}

/** Match Codex's compact link label without changing its click target. */
function linkTextOf(url) {
  let label = url.replace(/^https?:\/\//i, '').split('#')[0]
  try {
    const u = new URL(url)
    label = u.host + (u.pathname === '/' ? '' : u.pathname) + u.search
    const parts = u.pathname.split('/').filter(Boolean)
    if (label.length > 48 && parts.length > 1) label = u.host + '/…/' + parts[parts.length - 1] + u.search
  } catch {
    // The terminal can still show a plain label.
  }
  return label.length > 48 ? label.slice(0, 47) + '…' : label
}

function cleanText(value) {
  return String(value || '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 1000)
}

function descriptionOf(title, context) {
  const text = cleanText(context)
  const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const heading = normalize(title)
  const desc = normalize(text)
  if (heading && (heading === desc || (heading.length >= 12 && desc.startsWith(heading + ' ')))) return ''
  return text
}

export function register(on) {
  // Runs before your first prompt, and again after every reload.
  on('session.start', async ($, e, next) => {
    active = false
    // /feed — immediate lets the pane open while Claude is working.
    try {
      await $.command.register({
        name: 'feed',
        description: 'Open the WaitFeed feed reader pane',
        immediate: true,
      })
    } catch {
      // A taken command name must not kill the rest of the session start.
    }
    // /waitfeed — the card's own show/hide. ctrl+n is bound to this command
    // (see `waitfeed init`), so the key is a plain command run: the mod flips
    // its own flag and redraws, and the same key always reverses it. It must
    // be immediate so the key works mid-turn, while the card is showing.
    try {
      await $.command.register({
        name: 'waitfeed',
        description: 'Show or hide the WaitFeed news card',
        immediate: true,
      })
    } catch {
      // Same: a taken name must not kill the rest of the session start.
    }
    try {
      await refresh($)
    } catch {
      // No cache yet — the first pipeline cycle fills it; empty states draw.
    }
    $.clock.every(CHECK_MS, async () => {
      if (inFlight || (!active && !reported && !paneOpen)) return
      if (active === reported && Date.now() < nextCheck) return
      inFlight = true
      nextCheck = Date.now() + HEARTBEAT_MS
      try {
        reported = active
        await report($, active ? 'working' : 'idle')
        await refresh($)
        $.ui.invalidate('ui.render')
      } finally {
        inFlight = false
      }
    })
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    active = false
    paneOpen = false
    if (reported) await report($, 'closed')
    reported = false
    return next(e)
  })

  // Runs when you type /feed — open the pane with the keyboard; Esc closes it.
  on('command.run', { command: 'feed' }, async ($) => {
    await report($, active ? 'working' : 'idle')
    await refresh($)
    await $.ui.open({ id: PANE, title: 'WaitFeed — feed', focus: true, closeOnEscape: true })
    paneOpen = true
    // A fresh open starts the cursor on the first UPCOMING row again; the
    // autoFocus'ed row will raise ui.focus onto it anyway once it lands.
    ringKey = 'up-0'
    rowKeys = []
    // Print nothing in the transcript — the pane IS the response.
    return {}
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) paneOpen = false
    return next(e)
  })

  // Runs when you press ctrl+n (the /waitfeed command): flip the card's own
  // show/hide and redraw the footer. Nothing prints, no file changes — the same
  // instant, reversible toggle OpenCode's ctrl+o gives, on the one key.
  on('command.run', { command: 'waitfeed' }, async ($) => {
    cardHidden = !cardHidden
    if (cardHidden) active = false
    $.ui.invalidate('ui.render')
    return {}
  })

  // Claude's native footer sits below the prompt. The Chat command owns
  // Ctrl+N, so drawing this card never changes focus or handles keystrokes.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const existing = e.props.text
    const rows = e.props.maxRows - (existing ? existing.split('\n').length : 0)
    active = !!e.props.isWorking && !cardHidden && rows > 0
    if (!active || !reported || (!current && inFlight)) return next(e)
    if (newsModeOf(newsConfig) === 'hide' || current === null) return next(e)
    const it = current
      ? visibleStory(current)
      : cacheItems.map(visibleStory).find(item => item && !seen[itemKeyOf(item)])
    if (!it) return next(e)

    const { Box, Text, Link } = $.ui.resolve(e)
    const title = cleanText(it.title || it.id)
    const badge = BAR + ' [' + it.source + '] '
    const meta = tickerMeta(it)
    const showMeta = meta && e.props.columns >= meta.length + 24
    const url = typeof it.url === 'string' ? it.url.trim() : ''
    const link = rows >= 2 && /^https?:\/\//i.test(url) && url.length <= 2048
    const desc = rows > (link ? 2 : 1) ? descriptionOf(title, it.context) : ''
    // Reserve the link and at least one description row. A short headline
    // leaves up to three rows for the description in Claude's five-row footer.
    const bodyRows = rows - (link ? 1 : 0)
    const titleWidth = Math.max(1, e.props.columns - (showMeta ? meta.length + 1 : 0))
    const titleRows = Math.min(bodyRows - (desc ? 1 : 0), Math.ceil((badge.length + title.length) / titleWidth))
    const heading = Text({
      maxLines: titleRows,
      children: [
        Text({ color: CHANNEL_COLOR[it.source] || MUTED, children: [badge] }),
        Text({ children: [title] }),
      ],
    })
    const line = [heading]
    if (showMeta) {
      line.push(Text({ color: MUTED, maxLines: 1, children: [meta] }))
    }
    const children = [Box({ flexDirection: 'row', justifyContent: 'space-between', columnGap: 1, children: line })]
    if (desc) children.push(Text({ color: MUTED, maxLines: bodyRows - titleRows, children: ['   ' + desc] }))
    if (link) {
      children.push(Text({
        color: MUTED, maxLines: 1,
        children: ['   > ', Link({ href: url, label: linkTextOf(url) })],
      }))
    }
    if (existing) children.push(await next(e))
    return Box({ flexDirection: 'column', width: e.props.columns, children })
  })

  // The pane: one pressable row per headline, its description under it.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    // Leave other mods' panes alone.
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    // The cursor list's draw order refills at every render of THIS pane;
    // renders of other panes never reach past the guard above.
    rowKeys = []
    const playing = visibleStory(current)
    const groups = groupItems(cacheItems.map(visibleStory).filter(Boolean), playing)
    // The hint bar leads the pane: the keys that work here, in one line.
    const children = [
      Text({
        children: ['↑/↓ move · Enter open · Esc close'],
        dimColor: true,
      }),
      Text({
        children: ['WaitFeed — seen ' + groups.seen.length + ' · new ' + groups.upcoming.length],
        dimColor: true,
      }),
      Text({ children: [' '] }),
    ]
    if (!playing && !groups.seen.length && !groups.upcoming.length) {
      children.push(
        Text({
          children: ['No stories available. Run npx waitfeed init to choose news sources.'],
          dimColor: true,
        }),
      )
      return Box({ flexDirection: 'column', children })
    }

    /** Rows of buttons: the docs' own list pattern — a press anywhere on the
     * row counts as one press. Keys are index-tagged: a Button key may hold
     * letters, digits, `_` and `-` only, and a URL would break that. Each
     * row is ONE line (no description under it — that lives in the cache),
     * so a cursor step and a scrolled row are the same unit everywhere. */
    const rows = (items, tag, focusRow) => {
      const out = []
      items.slice(0, PANE_MAX_ROWS).forEach((it, i) => {
        rowKeys.push(tag + '-' + i)
        const upcoming = !seen[itemKeyOf(it)]
        const rowChildren = [
          Text({ children: ['[' + it.source + ']'], dimColor: true }),
          Text({ children: [' ' + (it.title || it.id)], bold: upcoming }),
        ]
        const meta = metaOf(it)
        if (meta) rowChildren.push(Text({ children: ['  ' + meta], dimColor: true }))
        out.push(
          Button({
            key: tag + '-' + i,
            // The docs' focus prop (accepts only `true`): the first UPCOMING
            // row takes it so the pane opens with a visible highlighted row;
            // every other control omits it.
            ...(focusRow && i === 0 ? { autoFocus: true } : {}),
            children: rowChildren,
            onPress: async () => {
              try {
                await openLink($, it.url || '')
              } catch {
                await $.ui.toast('The link could not be opened')
              }
            },
          }),
        )
      })
      return out
    }

    if (playing) {
      children.push(
        Text({ children: ['NOW PLAYING'], bold: true }),
        ...rows([playing], 'now', !groups.upcoming.length),
        Text({ children: [' '] }),
      )
    }
    children.push(
      Text({ children: ['UPCOMING — new to you (' + groups.upcoming.length + ')'], bold: true }),
      ...rows(groups.upcoming, 'up', true),
      Text({ children: [' '] }),
      Text({ children: ['SEEN — already brought to you (' + groups.seen.length + ')'], bold: true }),
      ...rows(groups.seen, 'sn'),
    )
    return Box({ flexDirection: 'column', children })
  })

  // Where the ring is: the cursor reads it before each step. autoFocus on
  // the first UPCOMING row raises this on open, Tab lands here, a click
  // lands here. Our own $.ui.focus moves re-enter beneath this hook, so
  // recording never loops.
  on('ui.focus', { requestId: 'waitfeed' }, async ($, e, next) => {
    if (e.component === 'Pane' && e.element) {
      ringKey = e.element
    }
    return next(e)
  }).catch(async ($, e, next) => next(e)) // a thrown record lets the ring move

  // The sticky-cursor translation — the heart of the pane. An arrow (by
  // ±1, no pointer) or a wheel tick (by ±1 or a crowded sum, pointer set)
  // over the pane becomes ONE cursor step: the ring moves onto the next
  // pressable row and the window slides FOR the cursor, only the least
  // amount that keeps it visible ('nearest' does not move when it already
  // shows). PageUp/PageDown/Home/End ride next(e) — their window keeping
  // the docs' job. Our own reveal scrolls re-enter beneath this hook; a
  // deny (this site does not hold the keyboard) fails soft to next(e).
  on('ui.scroll', { requestId: 'waitfeed' }, async ($, e, next) => {
    if (e.component !== 'Pane') return next(e)
    // The moves this hook itself calls for ride next — the loop breaker.
    if (e.origin.kind === 'plugin') return next(e)
    // A page or a jump of rows keeps scrolling the window: documented.
    if (!e.pointer && Math.abs(e.by) > 1) return next(e)
    const dir = e.by > 0 ? 1 : -1
    const key = neighborRowKey(dir)
    // At either list edge: keep the window, move nothing.
    if (!key) return {}
    const move = await $.ui.focus({ requestId: PANE, key: key })
    if (move && move.deny) return next(e)
    ringKey = key
    await $.ui.scroll({ to: { key: key }, block: 'nearest' })
    return {}
  }).catch(async ($, e, next) => next(e)) // a thrown steer scrolls as the host would
}
