import { localizedError, localizedMessage as t } from "../shared/localized-message";
import type { PlaylistMutationResult, PlaylistRequest } from "../shared/messages";
import type { Playlist } from "../shared/playlists";
import { MAX_PLAYLISTS, PLAYLIST_TOMBSTONE_TTL, prunePlaylistTombstones } from "../shared/playlists";
import { assertPlaylistStoreReadable } from "../shared/storage";
import type { LocalData } from "../shared/storage";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import { playlistIndex, playlistText, playlistTracks } from "./playlist-validation";

interface PlaylistDeps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  save(patch: Partial<LocalData>): Promise<void>;
}

export function createPlaylistManager({ run, getData, save }: PlaylistDeps) {
  async function handle(input: PlaylistRequest | (() => PlaylistRequest | Promise<PlaylistRequest>)): Promise<PlaylistMutationResult> {
    return run(async () => {
      const request = typeof input === "function" ? await input() : input;
      const data = getData();
      assertPlaylistStoreReadable(data, "playlists");
      const store = prunePlaylistTombstones(data.playlists);
      const items = { ...store.items };
      const deleted = { ...store.deleted };
      const requirePlaylist = (value: unknown): Playlist => {
        const id = playlistText(value, 200);
        if (!Object.hasOwn(items, id)) throw localizedError("playlistsPlaylistNotFound");
        return items[id];
      };
      const ensureCapacity = () => {
        if (Object.keys(items).length >= MAX_PLAYLISTS) throw localizedError("playlistsYouCanHaveUpTo200Playlists");
      };
      const create = (name: string, tracks: unknown, description?: string, checkDuplicates = true): Playlist => {
        ensureCapacity();
        const now = Date.now();
        const playlist: Playlist = {
          id: crypto.randomUUID(), name: playlistText(name, 80),
          tracks: playlistTracks(tracks, [], data.library, checkDuplicates), createdAt: now, updatedAt: now, visibility: "private",
          ...(description !== undefined ? { description: playlistText(description, 300) } : {}),
        };
        items[playlist.id] = playlist;
        return playlist;
      };
      let playlist: Playlist;
      let deletedAt: number | undefined;
      let deletedPlaylist: Playlist | undefined;
      switch (request.type) {
        case "playlist-create":
          playlist = create(request.name, request.tracks === undefined ? [] : request.tracks, request.description);
          break;
        case "playlist-save-mix": {
          const mixId = playlistText(request.mixId, 200);
          const mix = data.mixes.find(item => item.id === mixId);
          if (!mix) throw localizedError("mixesMixNotFound");
          const tracks = mix.trackKeys.map(key => {
            const track = data.mixTracks[mixId]?.tracks[key];
            if (!track) throw localizedError("playlistsCouldNotFindTrackDetailsForThisMix");
            return playlistTrackSnapshot(track);
          });
          playlist = create(mix.name, tracks, mix.description);
          break;
        }
        case "playlist-duplicate": {
          const original = requirePlaylist(request.id);
          playlist = create(t("appearanceSettingsCopyOf1", original.name.slice(0, 75)), original.tracks.map(playlistTrackSnapshot), original.description, false);
          break;
        }
        case "playlist-restore": {
          ensureCapacity();
          const restored = request.playlist;
          if (!restored || typeof restored !== "object" || Array.isArray(restored)) throw localizedError("playlistsInvalidPlaylist");
          const id = playlistText(restored.id, 200);
          if (!Object.hasOwn(deleted, id) || deleted[id] !== request.deletedAt
            || !Number.isFinite(request.deletedAt) || Date.now() - request.deletedAt >= PLAYLIST_TOMBSTONE_TTL
            || Object.hasOwn(items, id)) throw localizedError("playlistsCouldNotUndoDeletion");
          if (!Number.isFinite(restored.createdAt) || restored.createdAt < 0 || !Number.isFinite(restored.updatedAt)
            || restored.updatedAt < restored.createdAt || restored.updatedAt > request.deletedAt
            || (restored.visibility !== undefined && restored.visibility !== "private")) throw localizedError("playlistsInvalidPlaylist");
          playlist = {
            id, name: playlistText(restored.name, 80), tracks: playlistTracks(restored.tracks, [], data.library, false),
            createdAt: restored.createdAt, updatedAt: Math.max(Date.now(), request.deletedAt + 1), visibility: "private",
            ...(restored.description !== undefined ? { description: playlistText(restored.description, 300) } : {}),
          };
          delete deleted[id];
          items[id] = playlist;
          break;
        }
        case "playlist-delete":
        case "playlist-update":
        case "playlist-add":
        case "playlist-remove":
        case "playlist-reorder": {
          const previous = requirePlaylist(request.id);
          playlist = { ...previous, tracks: [...previous.tracks], updatedAt: Math.max(Date.now(), previous.updatedAt + 1) };
          if (request.type === "playlist-delete") {
            deletedPlaylist = structuredClone({ ...previous, tracks: previous.tracks.map(playlistTrackSnapshot) });
            delete items[playlist.id];
            deletedAt = playlist.updatedAt;
            deleted[playlist.id] = deletedAt;
            break;
          }
          if (request.type === "playlist-update") {
            if (request.name === undefined && request.description === undefined) throw localizedError("playlistsEnterANameOrDescriptionToChange");
            if (request.name !== undefined) playlist.name = playlistText(request.name, 80);
            if (request.description !== undefined) playlist.description = playlistText(request.description, 300);
          }
          if (request.type === "playlist-add") {
            const tracks = playlistTracks(request.tracks, playlist.tracks, data.library);
            if (!tracks.length) throw localizedError("playlistsChooseTracksToAdd");
            playlist.tracks.push(...tracks);
          }
          if (request.type === "playlist-remove") playlist.tracks.splice(playlistIndex(request.index, playlist.tracks.length), 1);
          if (request.type === "playlist-reorder") {
            const from = playlistIndex(request.from, playlist.tracks.length);
            const to = playlistIndex(request.to, playlist.tracks.length);
            playlist.tracks.splice(to, 0, playlist.tracks.splice(from, 1)[0]);
          }
          items[playlist.id] = playlist;
          break;
        }
        default:
          throw localizedError("playlistsInvalidPlaylistOperation");
      }
      await save({ playlists: { items, deleted, prunedBefore: store.prunedBefore ?? 0 } });
      return { ok: true, id: playlist.id, ...(deletedAt !== undefined ? { deletedAt, playlist: deletedPlaylist } : {}) };
    });
  }
  return { handle };
}
