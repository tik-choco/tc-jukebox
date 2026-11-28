import { fnv1a, normalizeTag, normalizeTags } from "../core/features";
import { sanitizeArtwork } from "../core/protocol";
import type { Track } from "../core/types";
import type { NowPlayingListened } from "../shared/messages";
import { VIDEO_ID, youtubeThumbnail } from "../shared/youtube";

const sources = new Map([
  ["open.spotify.com", "Spotify"],
  ["music.youtube.com", "YouTube Music"],
  ["music.apple.com", "Apple Music"],
  ["soundcloud.com", "SoundCloud"],
  ["music.amazon.co.jp", "Amazon Music"],
  ["music.amazon.com", "Amazon Music"],
]);

export function nowPlayingSource(sender: chrome.runtime.MessageSender): string | undefined {
  if (sender.id !== chrome.runtime.id || !sender.tab?.url || (sender.frameId ?? 0) !== 0) return;
  try {
    const url = new URL(sender.tab.url);
    if (url.protocol === "https:" && !url.port) return sources.get(url.hostname);
  } catch { /* A tab without a valid URL cannot be an import source. */ }
}

type ListenedTrack = Pick<NowPlayingListened, "title" | "artist" | "artwork" | "spotifyId"> & {
  youtubeId?: string;
  durationSec?: number;
  tags?: string[];
};

export function toListenedTrack(input: ListenedTrack): Track | undefined {
  if (typeof input.title !== "string" || typeof input.artist !== "string") return;
  const title = input.title.trim().slice(0, 200).trim();
  const artist = input.artist.trim().slice(0, 120).trim();
  if (!normalizeTag(title) || !normalizeTag(artist)) return;
  const youtubeId = typeof input.youtubeId === "string" && VIDEO_ID.test(input.youtubeId) ? input.youtubeId : undefined;
  const spotifyId = typeof input.spotifyId === "string" && /^[A-Za-z0-9]{22}$/.test(input.spotifyId) ? input.spotifyId : undefined;
  const key = JSON.stringify([normalizeTag(artist), normalizeTag(title)]);
  const id = youtubeId ? `yt:${youtubeId}` : spotifyId ? `sp:${spotifyId}` : `ext:${fnv1a(key).toString(16)}`;
  const duration = input.durationSec ?? 0;
  return {
    id, title, artist, youtubeId, spotifyId,
    artwork: sanitizeArtwork(input.artwork) ?? (youtubeId ? youtubeThumbnail(youtubeId) : undefined),
    durationSec: Number.isFinite(duration) && duration > 0 && duration < 36_000 ? Math.round(duration) : undefined,
    tags: normalizeTags(input.tags ?? []),
  };
}
