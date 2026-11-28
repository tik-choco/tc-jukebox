import type { Track } from "../core/types";
import { aiSongTrack } from "../shared/ai-songs";
import type { PlaySource } from "../shared/messages";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import type { LocalData } from "../shared/storage";

const SHELF_SIZE = 10;
type HomeData = Pick<LocalData, "library" | "playlists" | "smartPlaylistsV1" | "mixes" | "mixTracks" | "aiSongs">;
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

function libraryCard({ track }: HomeData["library"][number]): HomeCard {
  return {
    id: track.id, title: track.title, subtitle: track.artist, artwork: track.artwork, tracks: [track],
    play: { type: "play", source: "library", trackId: track.id },
  };
}

function collectionCard(source: PlaySource, name: string, kind: string, tracks: readonly Track[]): HomeCard {
  return {
    id: source, title: name, subtitle: `${kind} ・ ${tracks.length} 曲`,
    tracks, artwork: tracks.find(track => track.artwork)?.artwork,
    play: { type: "play", source },
  };
}

export function homeShelves({ library, mixes, mixTracks, playlists, smartPlaylistsV1, aiSongs }: HomeData): HomeShelf[] {
  const recent = [...library].sort((a, b) => b.addedAt - a.addedAt);
  const mostPlayed = recent.filter(entry => entry.plays > 0).sort((a, b) => b.plays - a.plays);
  const ownSongs = Object.values(aiSongs?.items ?? {}).filter(song => !song.source).sort((a, b) => b.createdAt - a.createdAt);
  const collections = [
    ...mixes.map(mix => ({ createdAt: mix.createdAt, card: () => {
      const tracks = mixTracks[mix.id]?.tracks;
      return collectionCard(`mix:${mix.id}`, mix.name, "ミックス", mix.trackKeys.flatMap(key => tracks?.[key] ? [tracks[key]] : []));
    } })),
    ...Object.values(playlists.items).map(playlist => ({ createdAt: playlist.createdAt,
      card: () => collectionCard(`playlist:${playlist.id}`, playlist.name, "プレイリスト", playlist.tracks) })),
    ...Object.values(smartPlaylistsV1?.items ?? {}).map(playlist => ({ createdAt: playlist.createdAt,
      card: () => collectionCard(`smart-playlist:${playlist.id}`, playlist.name, "スマート", resolveSmartPlaylist(playlist, library)) })),
  ].sort((a, b) => b.createdAt - a.createdAt).slice(0, SHELF_SIZE).map(item => item.card());
  return [
    { id: "recent", title: "最近追加した曲", cards: recent.slice(0, SHELF_SIZE).map(libraryCard) },
    { id: "frequent", title: "よく聴く曲", cards: mostPlayed.slice(0, SHELF_SIZE).map(libraryCard) },
    { id: "liked", title: "いいねした曲", cards: recent.filter(entry => entry.liked).slice(0, SHELF_SIZE).map(libraryCard) },
    { id: "collections", title: "最近のミックス・プレイリスト", cards: collections },
    { id: "ai", title: "AI で作った曲", cards: ownSongs.slice(0, SHELF_SIZE).map(song => {
      const track = aiSongTrack(song);
      return { id: song.id, title: song.title, subtitle: track.artist, tracks: [track],
        play: { type: "ai-song-play" as const, id: song.id } };
    }) },
  ].filter(shelf => shelf.cards.length > 0);
}
