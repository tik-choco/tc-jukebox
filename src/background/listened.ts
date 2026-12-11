import { normalizeTag, normalizeTags } from "../core/features";
import { sanitizeArtwork } from "../core/protocol";
import type { Track } from "../core/types";
import type { NowPlayingListened } from "../shared/messages";
import { externalTrackId } from "../shared/playlist-track";
import { isSpotifyEnabled } from "../shared/spotify-config";
import { VIDEO_ID, youtubeThumbnail } from "../shared/youtube";

const sources = new Map([
  ["open.spotify.com", "Spotify"],
  ["music.youtube.com", "YouTube Music"],
  ["www.youtube.com", "YouTube"],
  ["music.apple.com", "Apple Music"],
  ["soundcloud.com", "SoundCloud"],
  ["music.amazon.co.jp", "Amazon Music"],
  ["music.amazon.com", "Amazon Music"],
]);

export function nowPlayingPage(sender: chrome.runtime.MessageSender): { site: string; origin: string } | undefined {
  if (sender.id !== chrome.runtime.id || !sender.tab || (sender.frameId ?? 0) !== 0) return;
  const value = sender.origin ?? sender.tab.url;
  if (!value) return;
  try {
    const url = new URL(value);
    const site = url.hostname === "open.spotify.com" && !isSpotifyEnabled() ? undefined : sources.get(url.hostname);
    if (url.protocol === "https:" && !url.port && site) return { site, origin: url.origin };
  } catch { /* A tab without a valid URL cannot be an import source. */ }
}

export function nowPlayingSource(sender: chrome.runtime.MessageSender): string | undefined {
  return nowPlayingPage(sender)?.site;
}

type ListenedTrack = Pick<NowPlayingListened, "title" | "artist" | "album" | "artwork" | "spotifyId"> & {
  youtubeId?: string;
  durationSec?: number;
  tags?: string[];
};

export function toListenedTrack(input: ListenedTrack): Track | undefined {
  if (typeof input.title !== "string" || typeof input.artist !== "string") return;
  const title = input.title.trim().slice(0, 200).trim();
  const artist = input.artist.trim().slice(0, 120).trim();
  const album = typeof input.album === "string" ? input.album.trim().slice(0, 200).trim() : "";
  if (!normalizeTag(title) || !normalizeTag(artist)) return;
  const youtubeId = typeof input.youtubeId === "string" && VIDEO_ID.test(input.youtubeId) ? input.youtubeId : undefined;
  const spotifyId = typeof input.spotifyId === "string" && /^[A-Za-z0-9]{22}$/.test(input.spotifyId) ? input.spotifyId : undefined;
  const id = youtubeId ? `yt:${youtubeId}` : spotifyId ? `sp:${spotifyId}` : externalTrackId(artist, title);
  const duration = input.durationSec ?? 0;
  return {
    id, title, artist, youtubeId, spotifyId,
    ...(album ? { album } : {}),
    artwork: sanitizeArtwork(input.artwork) ?? (youtubeId ? youtubeThumbnail(youtubeId) : undefined),
    durationSec: Number.isFinite(duration) && duration > 0 && duration < 36_000 ? Math.round(duration) : undefined,
    tags: normalizeTags(input.tags ?? []),
  };
}
