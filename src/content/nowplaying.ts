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

async function publishState(message: NowPlayingState, now: number): Promise<void> {
  if (!enabled) return;
  const key = JSON.stringify(message);
  if (now - stateSentAt < 1_000 || (key === stateKey && now < stateRetryAt)) return;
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

async function poll(): Promise<void> {
  if (!enabled) return;
  const metadata = navigator.mediaSession?.metadata;
  const title = metadata?.title?.trim().slice(0, 200) ?? "";
  const artist = metadata?.artist?.trim().slice(0, 120) ?? "";
  const album = metadata?.album?.trim().slice(0, 200) || undefined;
  const now = performance.now();
  if (!title || !artist || (youtube && !isYouTubeMusicMetadata(artist, album))) {
    void publishState(clearedState, now);
    tracker.suspend();
    return;
  }
  const snapshot: NowPlayingMetadata = {
    title,
    artist,
    album,
  };
  const isPlaying = playing();
  void publishState({ type: "np-state", ...snapshot, playing: isPlaying }, now);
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
