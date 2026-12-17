import { channelForSource, type WaitFeedConfig } from "../core/config"
import { preferredSource } from "../core/ticker"
import type { FeedItem } from "../core/types"

export * from "../core/reader-state"

/** An in-progress card survives a cache refresh, but changing its source
 * settings takes effect immediately, just as it does in the reader. */
export function visibleStory(it: FeedItem, cfg: WaitFeedConfig): FeedItem | undefined {
  const story = preferredSource(it, cfg)
  if (story.source === "RSS") return story
  const key = channelForSource(story.source)
  return key && cfg.sources[key] ? story : undefined
}
