import { trackKeys } from "../core/recommender";
import type { LibraryEntry, Track } from "../core/types";

export const MAX_PLAYLISTS = 200;
export const MAX_PLAYLIST_TRACKS = 500;
export const PLAYLIST_TOMBSTONE_TTL = 90 * 24 * 60 * 60 * 1000;

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  tracks: Track[];
  createdAt: number;
  updatedAt: number;
  visibility?: "private";
}

export interface PlaylistStore {
  items: Record<string, Playlist>;
  deleted: Record<string, number>;
  prunedBefore: number;
}

export function emptyPlaylists(): PlaylistStore {
  return { items: {}, deleted: {}, prunedBefore: 0 };
}

export function prunePlaylistTombstones(store: PlaylistStore, now = Date.now()): PlaylistStore {
  const cutoff = now - PLAYLIST_TOMBSTONE_TTL;
  const entries = Object.entries(store.deleted);
  const kept = entries.filter(([, time]) => Number.isFinite(time) && time > cutoff);
  if (kept.length === entries.length) return store;
  const expired = entries.some(([, time]) => Number.isFinite(time) && time <= cutoff);
  return {
    ...store,
    deleted: Object.fromEntries(kept),
    // Expiry includes the cutoff itself, while merge excludes only timestamps before the boundary.
    prunedBefore: expired ? Math.max(store.prunedBefore ?? 0, cutoff + 1) : store.prunedBefore ?? 0,
  };
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, canonicalValue(item)]));
  }
  return value;
}

/** Merge validated snapshots without consulting the clock or changing either input. */
export function mergePlaylists(local: PlaylistStore, remote: PlaylistStore): PlaylistStore {
  const items: [string, Playlist][] = [];
  const deleted: [string, number][] = [];
  const localBoundary = local.prunedBefore ?? 0;
  const ids = [...new Set([
    ...Object.keys(local.items), ...Object.keys(remote.items),
    ...Object.keys(local.deleted), ...Object.keys(remote.deleted),
  ])].sort();
  for (const id of ids) {
    const localItem = Object.hasOwn(local.items, id) ? local.items[id] : undefined;
    const remoteItem = Object.hasOwn(remote.items, id) ? remote.items[id] : undefined;
    let winner = localItem;
    if (remoteItem && (localItem || remoteItem.updatedAt >= localBoundary)) {
      if (!winner || remoteItem.updatedAt > winner.updatedAt) winner = remoteItem;
      else if (remoteItem.updatedAt === winner.updatedAt && remoteItem !== winner) {
        const canonicalLocal = canonicalValue(winner) as Playlist;
        const canonicalRemote = canonicalValue(remoteItem) as Playlist;
        winner = JSON.stringify(canonicalRemote) > JSON.stringify(canonicalLocal) ? canonicalRemote : canonicalLocal;
      }
    }
    const deletedAt = Math.max(
      Object.hasOwn(local.deleted, id) ? local.deleted[id] : -Infinity,
      Object.hasOwn(remote.deleted, id) ? remote.deleted[id] : -Infinity,
    );
    // A later restore can supersede a tombstone. Deletion wins equal timestamps.
    if (Number.isFinite(deletedAt) && (!winner || deletedAt >= winner.updatedAt)) {
      deleted.push([id, deletedAt]);
    } else if (winner) {
      items.push([id, structuredClone(winner)]);
    }
  }
  return {
    items: Object.fromEntries(items), deleted: Object.fromEntries(deleted),
    prunedBefore: Math.max(localBoundary, remote.prunedBefore ?? 0),
  };
}

/** Library aliases connect snapshots even after provider IDs or metadata change. */
export function playlistTrackIdentity(library: readonly Pick<LibraryEntry, "track" | "aliasKeys">[] = []) {
  const keysFor = (track: Track) => track.localAudioId ? [track.localAudioId] : trackKeys(track);
  const byKey = new Map<string, Set<string>>();
  for (const entry of library) {
    const keys = new Set([...keysFor(entry.track), ...(entry.track.localAudioId ? [] : entry.aliasKeys ?? [])]);
    const matches = new Set([...keys].map(key => byKey.get(key)).filter((set): set is Set<string> => !!set));
    for (const match of matches) for (const key of match) keys.add(key);
    for (const key of keys) byKey.set(key, keys);
  }
  return (track: Track): Set<string> => {
    const keys = new Set(keysFor(track));
    for (const key of keys) for (const alias of byKey.get(key) ?? []) keys.add(alias);
    return keys;
  };
}

export function playlistContainsTrack(
  tracks: readonly Track[], track: Track, library: readonly Pick<LibraryEntry, "track" | "aliasKeys">[] = [],
): boolean {
  const identity = playlistTrackIdentity(library);
  const keys = identity(track);
  return tracks.some(item => [...identity(item)].some(key => keys.has(key)));
}
