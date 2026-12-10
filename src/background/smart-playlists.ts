import { localizedError } from "../shared/localized-message";
import { assertPlaylistStoreReadable } from "../shared/storage";
import type { LocalData } from "../shared/storage";
import { emptySmartPlaylists, pruneSmartPlaylists } from "../shared/smart-playlists";
import type { SmartPlaylist } from "../shared/smart-playlists";
import type { SmartMutationResult, SmartPlaylistRequest } from "../shared/smart-playlist-messages";
import { parseSmartDefinition, parseSmartPlaylist, parseSmartPlaylists, smartText } from "../shared/smart-playlist-validation";
import { parseSmartVault } from "../shared/smart-vault";
import { PLAYLIST_TOMBSTONE_TTL } from "../shared/playlists";

interface Deps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  save(patch: Partial<LocalData>): Promise<void>;
}
export function createSmartPlaylistManager({ run, getData, save }: Deps) {
  return { handle(request: SmartPlaylistRequest): Promise<SmartMutationResult> {
    return run(async () => {
      const data = getData();
      assertPlaylistStoreReadable(data, "smartPlaylistsV1");
      const store = pruneSmartPlaylists(data.smartPlaylistsV1 ?? emptySmartPlaylists());
      const items = { ...store.items };
      const deleted = { ...store.deleted };
      const capacity = () => { if (Object.keys(items).length >= 200) throw localizedError("smartPlaylistsYouCanHaveUpTo200SmartPlaylists"); };
      let playlist: SmartPlaylist;
      let deletedAt: number | undefined;
      switch (request.type) {
        case "smart-playlist-create": {
          capacity();
          const now = Math.max(Date.now(), store.prunedBefore);
          playlist = { id: crypto.randomUUID(), name: smartText(request.name), definition: parseSmartDefinition(request.definition),
            createdAt: now, updatedAt: now, visibility: "private" };
          items[playlist.id] = playlist;
          break;
        }
        case "smart-playlist-update":
        case "smart-playlist-delete": {
          const id = smartText(request.id, 200);
          if (!Object.hasOwn(items, id)) throw localizedError("smartPlaylistsSmartPlaylistNotFound");
          const previous = items[id];
          const updatedAt = Math.max(Date.now(), previous.updatedAt + 1);
          if (request.type === "smart-playlist-delete") {
            playlist = structuredClone(previous);
            delete items[id];
            deletedAt = updatedAt;
            deleted[id] = updatedAt;
          } else {
            playlist = { ...previous, name: smartText(request.name), definition: parseSmartDefinition(request.definition), updatedAt };
            items[id] = playlist;
          }
          break;
        }
        case "smart-playlist-restore": {
          capacity();
          playlist = parseSmartPlaylist(request.playlist);
          const time = request.deletedAt;
          if (!Number.isSafeInteger(time) || time < 0 || Date.now() - time >= PLAYLIST_TOMBSTONE_TTL
            || deleted[playlist.id] !== time || Object.hasOwn(items, playlist.id) || playlist.updatedAt > time) throw localizedError("playlistsCouldNotUndoDeletion");
          playlist = { ...playlist, updatedAt: Math.max(Date.now(), time + 1) };
          items[playlist.id] = playlist;
          delete deleted[playlist.id];
          break;
        }
        default: throw localizedError("smartPlaylistsInvalidSmartPlaylistOperation");
      }
      const next = { items, deleted, prunedBefore: store.prunedBefore };
      // Deletion also lets older local stores shrink back under the vault size limit.
      const validated = request.type === "smart-playlist-delete" ? parseSmartPlaylists(next) : parseSmartVault(next);
      await save({ smartPlaylistsV1: validated });
      return { ok: true, id: playlist.id, ...(deletedAt === undefined ? {} : { deletedAt, smartPlaylist: playlist }) };
    });
  } };
}
