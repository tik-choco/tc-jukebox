import { localizedMessage as t } from "../shared/localized-message";
import { sanitizeArtwork, sanitizeTrack } from "../core/protocol";
import type { LibraryEntry, Track } from "../core/types";
import { MAX_PLAYLIST_TRACKS, playlistTrackIdentity } from "../shared/playlists";
import { toListenedTrack } from "./listened";
import { AI_SONG_ID } from "../shared/ai-songs";

export function playlistText(value: unknown, maximum: number): string {
  if (typeof value !== "string" || value.length > maximum) throw new Error(t("playlistValidationUseNoMoreThan1Characters", maximum));
  return value.trim();
}

export function validatePlaylistTrack(value: unknown): Track {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("playlistValidationInvalidTrackDetails"));
  const raw = value as Record<string, unknown>;
  const id = raw.id;
  const title = playlistText(raw.title, 200);
  const artist = playlistText(raw.artist, 120);
  if (typeof id !== "string" || !id || id.length > 200 || !title || !Array.isArray(raw.tags) || raw.tags.length > 50) {
    throw new Error(t("playlistValidationInvalidTrackDetails"));
  }
  const tags = raw.tags.map(tag => playlistText(tag, 80));
  const track: Track = { id, title, artist, tags };
  if (typeof raw.album === "string") {
    const album = raw.album.trim().slice(0, 200);
    if (album) track.album = album;
  }
  if (raw.localAudioId !== undefined) {
    if (raw.localAudioId !== id || !AI_SONG_ID.test(id) || raw.youtubeId !== undefined || raw.spotifyId !== undefined) {
      throw new Error(t("playlistValidationInvalidAITrackID"));
    }
    track.localAudioId = id;
  }
  for (const field of ["youtubeId", "spotifyId"] as const) {
    if (raw[field] === undefined) continue;
    const pattern = field === "youtubeId" ? /^[A-Za-z0-9_-]{11}$/ : /^[A-Za-z0-9]{22}$/;
    if (typeof raw[field] !== "string" || !pattern.test(raw[field])) throw new Error(t("playlistValidationInvalidTrackID"));
    track[field] = raw[field];
  }
  const canonical = track.localAudioId ? track : track.youtubeId || track.spotifyId ? sanitizeTrack(track) : toListenedTrack(track);
  if (canonical?.id !== id) throw new Error(t("playlistValidationInvalidTrackID"));
  if (raw.artwork !== undefined) {
    if (typeof raw.artwork !== "string" || raw.artwork.length > 2048) throw new Error(t("playlistValidationInvalidImageURL"));
    track.artwork = sanitizeArtwork(raw.artwork);
  }
  if (raw.durationSec !== undefined) {
    if (typeof raw.durationSec !== "number" || !Number.isFinite(raw.durationSec) || raw.durationSec <= 0 || raw.durationSec >= 36000) {
      throw new Error(t("playlistValidationInvalidTrackDuration"));
    }
    track.durationSec = raw.durationSec;
  }
  return track;
}

export function playlistTracks(value: unknown, existing: readonly Track[], library: readonly LibraryEntry[], checkDuplicates = true): Track[] {
  if (!Array.isArray(value) || value.length > MAX_PLAYLIST_TRACKS) throw new Error(t("playlistValidationSelectUpTo500Tracks"));
  const tracks = value.map(validatePlaylistTrack);
  const identity = playlistTrackIdentity(library);
  const known = new Set(existing.flatMap(track => [...identity(track)]));
  for (const track of tracks) {
    const keys = identity(track);
    if (checkDuplicates && [...keys].some(key => known.has(key))) throw new Error(t("playlistValidationAlreadyInThePlaylist"));
    for (const key of keys) known.add(key);
  }
  if (existing.length + tracks.length > MAX_PLAYLIST_TRACKS) throw new Error(t("playlistValidationAPlaylistCanHoldUpTo500Tracks"));
  return tracks;
}

export function playlistIndex(value: unknown, length: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= length) throw new Error(t("playerInvalidTrackPosition"));
  return value;
}
