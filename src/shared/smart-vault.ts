import { localizedError } from "./localized-message";
import { emptySmartPlaylists, mergeSmartPlaylists } from "./smart-playlists";
import type { SmartPlaylistStore } from "./smart-playlists";
import { parseSmartPlaylists } from "./smart-playlist-validation";
import { protectRecordChanges } from "./record-store";

export const SMART_VAULT_APP = "tc-jukebox-smart-v1";
export const SMART_VAULT_SCHEMA = "tc-jukebox-smart/v1";
export function parseSmartVault(value: unknown): SmartPlaylistStore {
  const encoded = JSON.stringify(value);
  if (!encoded || new TextEncoder().encode(encoded).byteLength > 2 * 1024 * 1024) throw localizedError("vaultErrorSmartSize");
  return parseSmartPlaylists(value);
}
/** Preserve records edited locally after the controller captured its snapshot. */
export function protectSmartChanges(base: SmartPlaylistStore, current: SmartPlaylistStore, merged: SmartPlaylistStore): SmartPlaylistStore {
  return protectRecordChanges(base, current, merged);
}
export { emptySmartPlaylists, mergeSmartPlaylists };
