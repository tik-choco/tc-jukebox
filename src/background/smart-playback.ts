import type { LibraryEntry } from "../core/types";
import type { PlayerState } from "../shared/storage";
import type { PlaylistStore } from "../shared/playlists";
import type { SmartPlaylistStore } from "../shared/smart-playlists";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import { reconcilePlaylistQueue } from "./playlist-playback";

/** Reuse the existing queue retention and deletion behavior for rule edits. */
export function reconcileSmartQueue(player: PlayerState, previous: SmartPlaylistStore,
  next: SmartPlaylistStore, library: readonly LibraryEntry[]): PlayerState {
  const prefix = "smart-playlist:";
  if (!player.source.startsWith(prefix)) return player;
  const id = player.source.slice(prefix.length);
  const snapshot = (store: SmartPlaylistStore): PlaylistStore => {
    const item = Object.hasOwn(store.items, id) ? store.items[id] : undefined;
    return { deleted: store.deleted, prunedBefore: store.prunedBefore,
      items: item ? { [id]: { ...item, tracks: resolveSmartPlaylist(item, library) } } : {} };
  };
  const ordinary = { ...player, source: `playlist:${id}` as const };
  const result = reconcilePlaylistQueue(ordinary, snapshot(previous), snapshot(next), library);
  return result === ordinary ? player : { ...result, source: result.source === "mix" ? "mix" : player.source };
}
