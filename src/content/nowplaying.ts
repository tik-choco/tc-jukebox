import { sanitizeArtwork } from "../core/protocol";
import { extractSpotifyTrackId, ListeningTracker } from "../shared/listening";
import type { NowPlayingListened, NowPlayingResult } from "../shared/messages";

const tracker = new ListeningTracker();
function newDelivery(key: string) {
  tracker.reset();
  return {
    key, eventId: crypto.randomUUID(), ready: false, accepted: false, pending: false, retryAt: 0, progressed: false,
  };
}
let delivery = newDelivery("");

function playing(): boolean {
  const state = navigator.mediaSession?.playbackState;
  if (state === "playing") return true;
  if (state === "paused") return false;
  return [...document.querySelectorAll<HTMLMediaElement>("audio,video")]
    .some(media => !media.paused && !media.ended && media.readyState >= 3);
}

async function poll(): Promise<void> {
  const metadata = navigator.mediaSession?.metadata;
  const title = metadata?.title?.trim().slice(0, 200) ?? "";
  const artist = metadata?.artist?.trim().slice(0, 120) ?? "";
  if (!title || !artist) {
    tracker.suspend();
    return;
  }
  const key = JSON.stringify([artist, title]);
  if (delivery.key !== key) {
    delivery = newDelivery(key);
  }
  const isPlaying = playing();
  const now = performance.now();
  const media = [...document.querySelectorAll<HTMLMediaElement>("audio,video")]
    .filter(element => element.readyState >= 1);
  const element = media.find(element => !element.paused && !element.ended) ?? (!isPlaying ? media[0] : undefined);
  const hasPosition = element !== undefined && Number.isFinite(element.currentTime);
  // 同じ曲の 2 回目の再生は、再生位置の巻き戻り (5 秒以上進んだ後に 3 秒未満へ戻る) が見えたときだけ数える。
  // 再生位置が取れないサイトでは境界が分からないため、経過時間だけで別の再生とはみなさない (長い曲の二重計上を防ぐ)。
  if (hasPosition && delivery.progressed && element.currentTime < 3) delivery = newDelivery(key);
  const current = delivery;
  if (hasPosition && element.currentTime >= 5) current.progressed = true;
  if (tracker.sample(key, isPlaying, now)) current.ready = true;
  if (!current.ready || !isPlaying || current.accepted || current.pending || now < current.retryAt) return;
  const links = location.hostname === "open.spotify.com"
    ? [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="now-playing-widget"] a[href], [data-testid="nowplaying-widget"] a[href], .now-playing a[href]')]
      .map(anchor => anchor.getAttribute("href") ?? "")
    : [];
  const message: NowPlayingListened = {
    type: "np-listened",
    eventId: current.eventId,
    title,
    artist,
    album: metadata?.album?.trim().slice(0, 200) || undefined,
    artwork: metadata?.artwork?.map(item => sanitizeArtwork(item.src)).find(Boolean),
    spotifyId: extractSpotifyTrackId(links),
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

setInterval(poll, 1_000);
void poll();
