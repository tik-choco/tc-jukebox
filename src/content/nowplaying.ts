import { isYouTubeMusicMetadata, ListeningTracker } from "../shared/listening";
import { currentConsent } from "../shared/consent";
import type { NowPlayingListened, NowPlayingMetadata, NowPlayingResult, NowPlayingState } from "../shared/messages";

const tracker = new ListeningTracker();
const youtube = location.hostname === "www.youtube.com";
let enabled = false;
let consentRevision = 0;
function newDelivery(key: string) {
  tracker.reset();
  return {
    key, eventId: crypto.randomUUID(), ready: false, accepted: false, pending: false, retryAt: 0,
  };
}
let delivery = newDelivery("");
const clearedState: NowPlayingState = { type: "np-state", cleared: true };
let stateKey = JSON.stringify(clearedState);
let stateSentAt = -Infinity;
let stateRetryAt = Infinity;
// Keep the video identity local: automatic import still only sends Media Session metadata.
function youtubeVideoId(): string {
  const url = new URL(location.href);
  return url.pathname === "/watch" ? url.searchParams.get("v") ?? "" : "";
}
type MetadataSnapshot = { metadata: MediaMetadata | null | undefined; textKey: string; artworkVideoId?: string };
// Without a video-specific thumbnail, a change just before the URL is the only
// evidence that metadata arrived early. Never release unchanged stale metadata
// merely because a timeout elapsed.
const earlyMetadataWindowMs = 5_000;
let lastVideoId: string | undefined;
let lastFinishedVideoId: string | undefined;
let lastMetadata: MetadataSnapshot | undefined;
let lastMetadataChangedAt = -Infinity;
let navigationStart: { videoId: string; snapshot: MetadataSnapshot } | undefined;
let staleMetadata: MetadataSnapshot | undefined;
let staleArtworkVideoId: string | undefined;

function sameMetadata(left: MetadataSnapshot | undefined, right: MetadataSnapshot): boolean {
  return !!left && left.metadata === right.metadata && left.textKey === right.textKey
    && left.artworkVideoId === right.artworkVideoId;
}

// YouTube normally includes the video's thumbnail in Media Session metadata.
// Use its ID only locally to disambiguate the order of SPA and metadata updates.
function metadataVideoId(metadata: MediaMetadata | null | undefined): string | undefined {
  for (const image of metadata?.artwork ?? []) {
    try {
      const url = new URL(image.src);
      if (url.protocol === "https:" && /^i[0-9]?\.ytimg\.com$/.test(url.hostname)) {
        const id = /^\/(?:vi|vi_webp)\/([\w-]{11})\//.exec(url.pathname)?.[1];
        if (id) return id;
      }
    } catch { /* Ignore malformed artwork URLs. */ }
  }
}

async function publishState(message: NowPlayingState, now: number, force = false): Promise<void> {
  if (!enabled) return;
  const key = JSON.stringify(message);
  if (!force && (now - stateSentAt < 1_000 || (key === stateKey && now < stateRetryAt))) return;
  stateKey = key;
  stateSentAt = now;
  stateRetryAt = Infinity;
  try {
    const response: NowPlayingResult | undefined = await chrome.runtime.sendMessage(message);
    if (response?.accepted === false && stateSentAt === now) stateRetryAt = performance.now() + 30_000;
  } catch {
    if (stateSentAt === now) stateRetryAt = performance.now() + 1_000;
  }
}

function playing(): boolean {
  return navigator.mediaSession?.playbackState === "playing";
}

async function poll(forceState = false): Promise<void> {
  if (!enabled) return;
  const metadata = navigator.mediaSession?.metadata;
  const title = metadata?.title?.trim().slice(0, 200) ?? "";
  const artist = metadata?.artist?.trim().slice(0, 120) ?? "";
  const album = metadata?.album?.trim().slice(0, 200) || undefined;
  const now = performance.now();
  let navigated = false;
  if (youtube) {
    const videoId = youtubeVideoId();
    const artworkVideoId = metadataVideoId(metadata);
    const snapshot = { metadata, textKey: JSON.stringify([title, artist, album]), artworkVideoId };
    const metadataChanged = !!lastMetadata && !sameMetadata(lastMetadata, snapshot);
    navigated = lastVideoId !== undefined && videoId !== lastVideoId;
    if (navigated) {
      // Metadata can precede pushState (and an entire poll can see it first).
      const changedDuringNavigation = navigationStart?.videoId === lastVideoId
        && !sameMetadata(navigationStart?.snapshot, snapshot);
      const arrivedEarly = now - lastMetadataChangedAt <= earlyMetadataWindowMs || changedDuringNavigation;
      const matchingThumbnail = artworkVideoId !== undefined && artworkVideoId === videoId;
      // A thumbnail known to belong to the previous URL outweighs an object
      // replacement/recent change, unless fresh text accompanies this navigation.
      const changedText = lastMetadata?.textKey !== snapshot.textKey
        || changedDuringNavigation && navigationStart?.snapshot.textKey !== snapshot.textKey;
      const oldThumbnail = artworkVideoId !== undefined && artworkVideoId === lastVideoId && !changedText;
      staleMetadata = matchingThumbnail || (!oldThumbnail && (metadataChanged || arrivedEarly)) ? undefined : snapshot;
      staleArtworkVideoId = oldThumbnail ? artworkVideoId : undefined;
      // A change used for this navigation is not evidence for the next one.
      lastMetadataChangedAt = -Infinity;
      navigationStart = undefined;
      delivery = newDelivery("");
    } else if (metadataChanged && !(staleMetadata && staleArtworkVideoId && artworkVideoId === staleArtworkVideoId
      && staleMetadata.textKey === snapshot.textKey)) {
      // The first update after a URL-first transition belongs to that transition.
      lastMetadataChangedAt = staleMetadata ? -Infinity : now;
      staleMetadata = undefined;
      staleArtworkVideoId = undefined;
    }
    lastVideoId = videoId;
    lastMetadata = snapshot;
    if (videoId && artworkVideoId === videoId) {
      staleMetadata = undefined;
      staleArtworkVideoId = undefined;
    }
    if (staleMetadata) {
      void publishState(clearedState, now, forceState || navigated);
      tracker.suspend();
      return;
    }
  }
  if (!title || !artist) {
    void publishState(clearedState, now, forceState || navigated);
    tracker.suspend();
    return;
  }
  const snapshot: NowPlayingMetadata = {
    title,
    artist,
    album,
  };
  const isPlaying = playing();
  void publishState({ type: "np-state", ...snapshot, playing: isPlaying }, now, forceState || navigated);
  // Page previews and manual additions also support ordinary YouTube videos.
  // Only music metadata may contribute playback time or produce np-listened.
  if (youtube && !isYouTubeMusicMetadata(artist, album)) {
    tracker.suspend();
    return;
  }
  const key = JSON.stringify([artist, title]);
  if (delivery.key !== key) {
    delivery = newDelivery(key);
  }
  const current = delivery;
  if (tracker.sample(key, isPlaying, now)) current.ready = true;
  if (!current.ready || !isPlaying || current.accepted || current.pending || now < current.retryAt) return;
  const message: NowPlayingListened = {
    type: "np-listened",
    eventId: current.eventId,
    ...snapshot,
  };
  current.pending = true;
  try {
    const response: NowPlayingResult | undefined = await chrome.runtime.sendMessage(message);
    current.accepted = response?.accepted === true;
  } catch { /* Retry if the extension is temporarily unavailable. */ }
  finally {
    current.pending = false;
    current.retryAt = performance.now() + 30_000;
  }
}

function applyConsent(consent: unknown): void {
  enabled = currentConsent(consent)?.autoImport === true;
  delivery = newDelivery("");
  stateKey = JSON.stringify(clearedState);
  stateSentAt = -Infinity;
  stateRetryAt = Infinity;
  lastVideoId = undefined;
  lastFinishedVideoId = enabled && youtube ? youtubeVideoId() : undefined;
  lastMetadata = staleMetadata = undefined;
  staleArtworkVideoId = undefined;
  lastMetadataChangedAt = -Infinity;
  navigationStart = undefined;
  if (enabled) void poll();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.consent) {
    consentRevision++;
    applyConsent(changes.consent.newValue);
  }
});
const initialRevision = consentRevision;
void chrome.storage.local.get("consent").then(({ consent }) => {
  if (initialRevision === consentRevision) applyConsent(consent);
}).catch(() => { /* Collection stays disabled when consent cannot be read. */ });
setInterval(poll, 1_000);
// Ownership may end after a SPA snapshot was rejected by the background.
// Re-publish without waiting for the normal rejection retry interval.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "np-refresh" && sender.id === chrome.runtime.id && youtube && enabled) void poll(true);
});
if (youtube) document.addEventListener("yt-navigate-start", () => {
  if (enabled && lastVideoId !== undefined && lastMetadata) {
    navigationStart = { videoId: lastVideoId, snapshot: lastMetadata };
  }
});
if (youtube) document.addEventListener("yt-navigate-finish", () => {
  if (!enabled) return;
  const videoId = youtubeVideoId();
  const changed = videoId !== lastFinishedVideoId;
  lastFinishedVideoId = videoId;
  // Even if polling saw the URL first, re-publish once after navigation completes:
  // background may have cleared the snapshot while the tab was loading.
  void poll(changed);
  navigationStart = undefined;
});
