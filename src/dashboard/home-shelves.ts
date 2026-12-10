import type { Track } from "../core/types";
import { sanitizeArtwork } from "../core/protocol";
import { localizedMessage as t } from "../shared/localized-message";
import { aiSongTrack, playerTrackArtist } from "../shared/ai-songs";
import type { PlaySource } from "../shared/messages";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import type { LocalData } from "../shared/storage";

const SHELF_SIZE = 10;
type HomeData = Pick<LocalData, "library" | "playlists" | "smartPlaylistsV1" | "mixes" | "mixTracks" | "aiSongs" | "recommendations">;
type HomePlayback = { type: "play"; source: PlaySource; trackId?: string } | { type: "ai-song-play"; id: string };

export interface HomeCard {
  id: string;
  title: string;
  subtitle: string;
  artwork?: string;
  tracks: readonly Track[];
  play: HomePlayback;
}

interface HomeShelf {
  id: string;
  title: string;
  cards: HomeCard[];
}

function trackCard(track: Track, source: "library" | "recommendations"): HomeCard {
  return {
    id: track.id, title: track.title, subtitle: playerTrackArtist(track), artwork: track.artwork, tracks: [track],
    play: { type: "play", source, trackId: track.id },
  };
}

function collectionCard(source: PlaySource, name: string, kind: string, tracks: readonly Track[]): HomeCard {
  const count = t(tracks.length === 1 ? "popupTrackCountOne" : "popupTrackCount").replace("$1", String(tracks.length));
  return {
    id: source, title: name, subtitle: t("homeCollectionSubtitle").replace("$1", kind).replace("$2", count),
    tracks, artwork: tracks.find(track => sanitizeArtwork(track.artwork))?.artwork,
    play: { type: "play", source },
  };
}

export function homeShelves({ library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs, recommendations }: HomeData): HomeShelf[] {
  const recent = [...library].sort((a, b) => b.addedAt - a.addedAt);
  const mostPlayed = recent.filter(entry => entry.plays > 0).sort((a, b) => b.plays - a.plays);
  const ownSongs = Object.values(aiSongs?.items ?? {}).filter(song => !song.source).sort((a, b) => b.createdAt - a.createdAt);
  const collections = [
    ...mixes.map(mix => ({ createdAt: mix.createdAt, card: () => {
      const tracks = mixTracks[mix.id]?.tracks;
      return collectionCard(`mix:${mix.id}`, mix.name, t("dashboardMixes"), mix.trackKeys.flatMap(key => tracks?.[key] ? [tracks[key]] : []));
    } })),
    ...Object.values(playlists.items).map(playlist => ({ createdAt: playlist.createdAt,
      card: () => collectionCard(`playlist:${playlist.id}`, playlist.name, t("dashboardPlaylists"), playlist.tracks) })),
    ...Object.values(smartPlaylistsV1?.items ?? {}).map(playlist => ({ createdAt: playlist.createdAt,
      card: () => collectionCard(`smart-playlist:${playlist.id}`, playlist.name, t("homeSmartPlaylist"), resolveSmartPlaylist(playlist, library)) })),
  ].sort((a, b) => b.createdAt - a.createdAt).slice(0, SHELF_SIZE).map(item => item.card());
  return [
    { id: "recommendations", title: t("homeRecommendedForYou"),
      cards: recommendations.slice(0, SHELF_SIZE).map(({ track }) => trackCard(track, "recommendations")) },
    { id: "recent", title: t("homeRecent"), cards: recent.slice(0, SHELF_SIZE).map(({ track }) => trackCard(track, "library")) },
    { id: "frequent", title: t("homeMostPlayed"), cards: mostPlayed.slice(0, SHELF_SIZE).map(({ track }) => trackCard(track, "library")) },
    { id: "liked", title: t("dashboardLikedTracks"), cards: recent.filter(entry => entry.liked).slice(0, SHELF_SIZE).map(({ track }) => trackCard(track, "library")) },
    { id: "collections", title: t("homeCollections"), cards: collections },
    { id: "ai", title: t("dashboardAiTrack"), cards: ownSongs.slice(0, SHELF_SIZE).map(song => {
      const track = aiSongTrack(song);
      return { id: song.id, title: song.title, subtitle: t("dashboardAiTrack"), tracks: [track],
        play: { type: "ai-song-play" as const, id: song.id } };
    }) },
  ].filter(shelf => shelf.cards.length > 0);
}
