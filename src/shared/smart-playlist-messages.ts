import type { SmartDefinition, SmartPlaylist } from "./smart-playlists";

export type SmartPlaylistRequest =
  | { type: "smart-playlist-create"; name: string; definition: SmartDefinition }
  | { type: "smart-playlist-update"; id: string; name: string; definition: SmartDefinition }
  | { type: "smart-playlist-delete"; id: string }
  | { type: "smart-playlist-restore"; playlist: SmartPlaylist; deletedAt: number };
export type SmartMutationResult = { ok: true; id: string; deletedAt?: number; smartPlaylist?: SmartPlaylist };
export function isSmartPlaylistRequest(value: { type?: unknown }): value is SmartPlaylistRequest {
  return ["smart-playlist-create", "smart-playlist-update", "smart-playlist-delete", "smart-playlist-restore"].includes(String(value.type));
}
