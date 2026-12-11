import { mergePlaylists, prunePlaylistTombstones } from "./playlists";
import type { PlaylistStore } from "./playlists";

/** A synced store of records with deletion tombstones, shared by smart playlists and saved radio stations. */
export interface RecordStore<T> {
  items: Record<string, T>;
  deleted: Record<string, number>;
  prunedBefore: number;
}
type Stamped = { updatedAt: number };

// Reuse the ordinary playlist conflict, restoration and expiry rules without persisting tracks.
function asPlaylists<T>(store: RecordStore<T>): PlaylistStore {
  return { ...store, items: Object.fromEntries(Object.entries(store.items).map(([id, item]) => [id, { ...item, tracks: [] }])) } as unknown as PlaylistStore;
}
function fromPlaylists<T>(store: PlaylistStore): RecordStore<T> {
  return { ...store, items: Object.fromEntries(Object.entries(store.items).map(([id, item]) => {
    const { tracks: _tracks, ...record } = item;
    return [id, record as unknown as T];
  })) };
}
export function mergeRecordStores<T extends Stamped>(local: RecordStore<T>, remote: RecordStore<T>): RecordStore<T> {
  const bound = (store: RecordStore<T>, other: RecordStore<T>) => ({ ...store,
    items: Object.fromEntries(Object.entries(store.items).filter(([id, item]) => Object.hasOwn(other.items, id) || item.updatedAt >= other.prunedBefore)) });
  return fromPlaylists(mergePlaylists(asPlaylists(bound(local, remote)), asPlaylists(bound(remote, local))));
}
export function pruneRecordStore<T>(store: RecordStore<T>, now = Date.now()): RecordStore<T> {
  return fromPlaylists(prunePlaylistTombstones(asPlaylists(store), now));
}
/** Preserve records edited locally after the controller captured its snapshot. */
export function protectRecordChanges<T extends Stamped>(base: RecordStore<T>, current: RecordStore<T>, merged: RecordStore<T>): RecordStore<T> {
  const result = structuredClone(merged);
  const keys = new Set([...Object.keys(base.items), ...Object.keys(current.items), ...Object.keys(base.deleted), ...Object.keys(current.deleted)]);
  for (const id of keys) {
    if (JSON.stringify([base.items[id], base.deleted[id]]) === JSON.stringify([current.items[id], current.deleted[id]])) continue;
    if (current.prunedBefore > base.prunedBefore && Object.hasOwn(base.deleted, id)
      && base.deleted[id] < current.prunedBefore && !Object.hasOwn(current.deleted, id)
      && JSON.stringify(base.items[id]) === JSON.stringify(current.items[id])) {
      if (result.deleted[id] === base.deleted[id]) delete result.deleted[id];
      continue;
    }
    delete result.items[id];
    delete result.deleted[id];
    if (Object.hasOwn(current.items, id)) result.items[id] = structuredClone(current.items[id]);
    if (Object.hasOwn(current.deleted, id)) result.deleted[id] = current.deleted[id];
  }
  result.prunedBefore = Math.max(current.prunedBefore, merged.prunedBefore);
  // Apply the current expiry boundary before accepting a remote-only record.
  return mergeRecordStores(current, result);
}
