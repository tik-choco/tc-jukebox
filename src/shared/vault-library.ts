import type { LibraryEntry, Track } from "../core/types";
import { playlistTrackSnapshot } from "./playlist-track";

/** The portable library fields shared by snapshots and revision comparisons. */
export function portableLibraryEntry(entry: LibraryEntry): LibraryEntry {
  return {
    track: portableTrack(entry.track), liked: entry.liked, disliked: entry.disliked, plays: entry.plays,
    skips: entry.skips, addedAt: entry.addedAt, updatedAt: entry.updatedAt ?? entry.lastPlayedAt ?? entry.addedAt,
    shared: entry.track.localAudioId ? false : entry.shared,
    ...(entry.aliasKeys === undefined ? {} : { aliasKeys: [...entry.aliasKeys] }),
    ...(entry.lastPlayedAt === undefined ? {} : { lastPlayedAt: entry.lastPlayedAt }),
    ...(entry.friendHidden === undefined ? {} : { friendHidden: entry.friendHidden }),
  };
}

export function portableTrack(track: Track): Track {
  const { id, title, artist, youtubeId, spotifyId, artwork, durationSec, tags, localAudioId } = track;
  return playlistTrackSnapshot({ id, title, artist, tags: [...tags],
    ...(youtubeId === undefined ? {} : { youtubeId }), ...(spotifyId === undefined ? {} : { spotifyId }),
    ...(localAudioId === undefined ? {} : { localAudioId }),
    ...(artwork === undefined ? {} : { artwork }), ...(durationSec === undefined ? {} : { durationSec }) });
}
