import type { LibraryEntry, Track } from "../core/types";
import { playlistTrackSnapshot } from "./playlist-track";

/** The portable library fields shared by snapshots and revision comparisons. */
export function portableLibraryEntry(entry: LibraryEntry): LibraryEntry {
  const aliasKeys = portableAliasKeys(entry);
  return {
    track: portableTrack(entry.track), liked: entry.liked, disliked: entry.disliked, plays: entry.plays,
    skips: entry.skips, addedAt: entry.addedAt, updatedAt: entry.updatedAt ?? entry.lastPlayedAt ?? entry.addedAt,
    shared: entry.track.localAudioId ? false : entry.shared,
    ...(aliasKeys === undefined ? {} : { aliasKeys }),
    ...(entry.lastPlayedAt === undefined ? {} : { lastPlayedAt: entry.lastPlayedAt }),
    ...(entry.friendHidden === undefined ? {} : { friendHidden: entry.friendHidden }),
  };
}

/**
 * The vault does not store `source`. A row whose only Spotify marker is source "Spotify" would lose its restriction on restore,
 * so a per-track `sp:` alias key carries it. The key embeds the track id, so it never matches another entry.
 */
function portableAliasKeys(entry: LibraryEntry): string[] | undefined {
  const keys = entry.aliasKeys === undefined ? undefined : [...entry.aliasKeys];
  if (entry.source !== "Spotify" || entry.track.id.startsWith("sp:") || entry.track.spotifyId || keys?.some(key => key.startsWith("sp:"))) return keys;
  const marker = `sp:source:${entry.track.id}`.slice(0, 500);
  if (!keys) return [marker];
  if (keys.length >= 16) keys[15] = marker;
  else keys.push(marker);
  return keys;
}

export function portableTrack(track: Track): Track {
  const { id, title, artist, youtubeId, spotifyId, artwork, durationSec, tags, localAudioId } = track;
  return playlistTrackSnapshot({ id, title, artist, tags: [...tags],
    ...(youtubeId === undefined ? {} : { youtubeId }), ...(spotifyId === undefined ? {} : { spotifyId }),
    ...(localAudioId === undefined ? {} : { localAudioId }),
    ...(artwork === undefined ? {} : { artwork }), ...(durationSec === undefined ? {} : { durationSec }) });
}
