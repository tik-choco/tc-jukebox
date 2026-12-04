import type { LibraryEntry } from "../core/types";

export function hasRestrictedSpotifyMetadata({ track, aliasKeys, source, userYouTubeId }: LibraryEntry): boolean {
  if (userYouTubeId && userYouTubeId === track.youtubeId) return false;
  return track.id.startsWith("sp:") || Boolean(track.spotifyId)
    || Boolean(aliasKeys?.some(key => key.startsWith("sp:"))) || source === "Spotify";
}
