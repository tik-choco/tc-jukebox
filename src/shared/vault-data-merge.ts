import { trackKeys } from "../core/recommender";
import type { LibraryEntry } from "../core/types";
import { mergePlaylists } from "./playlists";
import type { PlaylistStore } from "./playlists";
import type { Mix, MixStore } from "./mixes";
import type { VaultData } from "./vault-data";
import { pruneLibraryTombstones } from "./library-tombstones";
import { emptyAiSongs } from "./ai-songs";

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
}

function newer<T extends { updatedAt?: number }>(left: T | undefined, right: T | undefined): T | undefined {
  if (!left) return right;
  if (!right) return left;
  const delta = (left.updatedAt ?? 0) - (right.updatedAt ?? 0);
  return delta ? delta > 0 ? left : right : canonical(left) >= canonical(right) ? left : right;
}

function libraryStore(data: VaultData) {
  return { items: Object.fromEntries(data.library.map(entry => [trackKeys(entry.track)[0], entry])),
    deleted: data.libraryDeleted, prunedBefore: data.libraryPrunedBefore ?? 0 };
}

function boundedLibrary(store: ReturnType<typeof libraryStore>, other: ReturnType<typeof libraryStore>) {
  // At the maximum safe timestamp, the boundary cannot advance by one and includes that final timestamp.
  return { ...store, items: Object.fromEntries(Object.entries(store.items).filter(([key, item]) =>
    Object.hasOwn(other.items, key) || (other.prunedBefore === Number.MAX_SAFE_INTEGER
      ? (item.updatedAt ?? 0) > other.prunedBefore : (item.updatedAt ?? 0) >= other.prunedBefore))) };
}

function mergeRecords<T extends { updatedAt?: number }>(
  left: { items: Record<string, T>; deleted: Record<string, number> },
  right: { items: Record<string, T>; deleted: Record<string, number> },
) {
  const items: [string, T][] = [];
  const deleted: [string, number][] = [];
  const keys = [...new Set([...Object.keys(left.items), ...Object.keys(right.items), ...Object.keys(left.deleted), ...Object.keys(right.deleted)])].sort();
  for (const key of keys) {
    const item = newer(Object.hasOwn(left.items, key) ? left.items[key] : undefined, Object.hasOwn(right.items, key) ? right.items[key] : undefined);
    const removed = Math.max(left.deleted[key] ?? -1, right.deleted[key] ?? -1);
    if (removed >= 0 && (!item || removed >= (item.updatedAt ?? 0))) deleted.push([key, removed]);
    else if (item) items.push([key, structuredClone(item)]);
  }
  return { items: Object.fromEntries(items), deleted: Object.fromEntries(deleted) };
}

function bounded<T extends { updatedAt?: number }>(
  store: { items: Record<string, T>; deleted: Record<string, number>; prunedBefore: number },
  other: { items: Record<string, T>; prunedBefore: number },
) {
  return { ...store, items: Object.fromEntries(Object.entries(store.items)
    .filter(([key, item]) => Object.hasOwn(other.items, key) || (item.updatedAt ?? 0) >= other.prunedBefore)) };
}

export function mergeVaultData(local: VaultData, remote: VaultData): VaultData {
  const localLibrary = libraryStore(local);
  const remoteLibrary = libraryStore(remote);
  const library = mergeRecords<LibraryEntry>(boundedLibrary(localLibrary, remoteLibrary), boundedLibrary(remoteLibrary, localLibrary));
  const libraryTombstones = pruneLibraryTombstones(library.deleted,
    Math.max(localLibrary.prunedBefore, remoteLibrary.prunedBefore), 0);
  const mixBoundary = Math.max(local.mixes.prunedBefore, remote.mixes.prunedBefore);
  const mixes = mergeRecords<Mix>(bounded(local.mixes, remote.mixes), bounded(remote.mixes, local.mixes));
  const settingsWinner = newer(
    { updatedAt: local.settingsUpdatedAt, settings: local.settings },
    { updatedAt: remote.settingsUpdatedAt, settings: remote.settings },
  )!;
  return { schema: local.schema, library: Object.values(library.items), libraryDeleted: libraryTombstones.deleted,
    libraryPrunedBefore: libraryTombstones.prunedBefore,
    playlists: mergePlaylists(bounded(local.playlists, remote.playlists), bounded(remote.playlists, local.playlists)),
    mixes: { ...mixes, prunedBefore: mixBoundary }, settings: structuredClone(settingsWinner.settings), settingsUpdatedAt: settingsWinner.updatedAt,
    ...(local.aiSongs || remote.aiSongs ? { aiSongs: mergeRecords(local.aiSongs ?? emptyAiSongs(), remote.aiSongs ?? emptyAiSongs()) } : {}) };
}

function protectRecords<T>(
  base: { items: Record<string, T>; deleted: Record<string, number>; prunedBefore?: number },
  current: { items: Record<string, T>; deleted: Record<string, number>; prunedBefore?: number },
  merged: { items: Record<string, T>; deleted: Record<string, number> },
) {
  const result = structuredClone(merged);
  const keys = new Set([...Object.keys(base.items), ...Object.keys(current.items), ...Object.keys(base.deleted), ...Object.keys(current.deleted)]);
  for (const key of keys) {
    if (canonical([base.items[key], base.deleted[key]]) === canonical([current.items[key], current.deleted[key]])) continue;
    // Expiring a tombstone advances the boundary without editing the underlying record.
    if ((current.prunedBefore ?? 0) > (base.prunedBefore ?? 0) && Object.hasOwn(base.deleted, key)
      && base.deleted[key] < (current.prunedBefore ?? 0) && !Object.hasOwn(current.deleted, key)
      && canonical(base.items[key]) === canonical(current.items[key])) {
      if (result.deleted[key] === base.deleted[key]) delete result.deleted[key];
      continue;
    }
    delete result.items[key];
    delete result.deleted[key];
    if (Object.hasOwn(current.items, key)) result.items[key] = structuredClone(current.items[key]);
    if (Object.hasOwn(current.deleted, key)) result.deleted[key] = current.deleted[key];
  }
  return result;
}

/** Keep every local record edited after the controller took its snapshot, regardless of remote clocks. */
export function protectVaultChanges(base: VaultData, current: VaultData, merged: VaultData): VaultData {
  const library = protectRecords(libraryStore(base), libraryStore(current), libraryStore(merged));
  const libraryBoundary = Math.max(current.libraryPrunedBefore ?? 0, merged.libraryPrunedBefore ?? 0);
  const libraryTombstones = pruneLibraryTombstones(library.deleted, libraryBoundary, 0);
  const playlists = protectRecords(base.playlists, current.playlists, merged.playlists);
  const mixes = protectRecords(base.mixes, current.mixes, merged.mixes);
  const settingsChanged = canonical([base.settings, base.settingsUpdatedAt]) !== canonical([current.settings, current.settingsUpdatedAt]);
  return { ...merged, library: Object.values(boundedLibrary({ ...library, prunedBefore: libraryBoundary }, libraryStore(current)).items),
    libraryDeleted: libraryTombstones.deleted, libraryPrunedBefore: libraryTombstones.prunedBefore,
    playlists: bounded({ ...playlists, prunedBefore: Math.max(current.playlists.prunedBefore, merged.playlists.prunedBefore) }, current.playlists) as PlaylistStore,
    mixes: bounded({ ...mixes, prunedBefore: Math.max(current.mixes.prunedBefore, merged.mixes.prunedBefore) }, current.mixes) as MixStore,
    settings: structuredClone(settingsChanged ? current.settings : merged.settings),
    settingsUpdatedAt: settingsChanged ? current.settingsUpdatedAt : merged.settingsUpdatedAt,
    ...(base.aiSongs || current.aiSongs || merged.aiSongs
      ? { aiSongs: protectRecords(base.aiSongs ?? emptyAiSongs(), current.aiSongs ?? emptyAiSongs(), merged.aiSongs ?? emptyAiSongs()) } : {}) };
}
