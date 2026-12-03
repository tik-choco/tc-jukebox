import { localizedMessage as t } from "./localized-message";
import { emptySmartPlaylists, mergeSmartPlaylists } from "./smart-playlists";
import type { SmartPlaylistStore } from "./smart-playlists";
import { parseSmartPlaylists } from "./smart-playlist-validation";

export const SMART_VAULT_APP = "tc-jukebox-smart-v1";
export const SMART_VAULT_SCHEMA = "tc-jukebox-smart/v1";
export function parseSmartVault(value: unknown): SmartPlaylistStore {
  const encoded = JSON.stringify(value);
  if (!encoded || new TextEncoder().encode(encoded).byteLength > 2 * 1024 * 1024) throw new Error(t("vaultErrorSmartSize"));
  return parseSmartPlaylists(value);
}
/** Preserve records edited locally after the controller captured its snapshot. */
export function protectSmartChanges(base: SmartPlaylistStore, current: SmartPlaylistStore, merged: SmartPlaylistStore): SmartPlaylistStore {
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
  return mergeSmartPlaylists(current, result);
}
export { emptySmartPlaylists, mergeSmartPlaylists };
