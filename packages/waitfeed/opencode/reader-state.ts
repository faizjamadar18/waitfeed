import type { WaitFeedConfig } from "../core/config"
import { itemKey, type ReaderState } from "../core/reader-state"
import { visibleStory, type FeedItem } from "../core/ticker"

export * from "../core/reader-state"
export { visibleStory }

/** The saved list includes completed stories for /feed. A disconnected
 * ticker may borrow the next usable card without advancing the queue. */
export function fallbackStory(items: FeedItem[], state: ReaderState, cfg: WaitFeedConfig) {
  const now = Date.now()
  for (const item of items) {
    if (state.glanced[itemKey(item)]) continue
    if (cfg.backend && item.time !== undefined && (item.time > now || now - item.time > 72 * 3600000)) continue
    const visible = visibleStory(item, cfg)
    if (visible) return visible
  }
}
