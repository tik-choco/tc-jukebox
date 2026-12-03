import { localizedMessage as t } from "./localized-message";
import type { LibraryEntry } from "../core/types";
import { trackKeys } from "../core/recommender";
import { MAX_LIBRARY_TOMBSTONES, pruneLibraryTombstones } from "./library-tombstones";
import type { MixStore } from "./mixes";
import { migrateMixStore } from "./mixes";
import type { PlaylistStore } from "./playlists";
import type { LocalData } from "./storage";
import { fields, object, parseLibrary, parseMixes, parsePlaylists, parseSettings, record, time } from "./vault-data-validation";
import { portableLibraryEntry, portableTrack } from "./vault-library";
import { portableVaultSettings } from "./vault-settings-fields";
import type { VaultSettings } from "./vault-settings-fields";
import { readAiSongs } from "./ai-songs";
import type { AiSongs } from "./ai-songs";
export { mergeVaultData, protectVaultChanges } from "./vault-data-merge";

export const VAULT_SCHEMA = "tc-jukebox/v1";
export const MAX_VAULT_BYTES = 16 * 1024 * 1024;

export interface VaultData {
  schema: typeof VAULT_SCHEMA;
  library: LibraryEntry[];
  libraryDeleted: Record<string, number>;
  libraryPrunedBefore: number;
  playlists: PlaylistStore;
  mixes: MixStore;
  settings: VaultSettings;
  settingsUpdatedAt: number;
  aiSongs?: AiSongs;
}

/** Reject external input before it can reach chrome.storage or the recommender. */
export function parseVaultData(value: unknown): VaultData {
  const encoded = JSON.stringify(value);
  if (!encoded || new TextEncoder().encode(encoded).byteLength > MAX_VAULT_BYTES) throw new Error(t("vaultErrorDataSize"));
  const raw = object(value);
  fields(raw, ["schema", "library", "libraryDeleted", "libraryPrunedBefore", "playlists", "mixes", "settings", "settingsUpdatedAt", "aiSongs"]);
  if (raw.schema !== VAULT_SCHEMA) throw new Error(t("vaultErrorSchema"));
  const library = parseLibrary(raw.library).sort((left, right) => {
    const a = trackKeys(left.track)[0];
    const b = trackKeys(right.track)[0];
    return a < b ? -1 : a > b ? 1 : 0;
  });
  if (new Set(library.map(entry => trackKeys(entry.track)[0])).size !== library.length) throw new Error(t("vaultErrorDuplicateTracks"));
  return { schema: VAULT_SCHEMA, library, libraryDeleted: record(raw.libraryDeleted, MAX_LIBRARY_TOMBSTONES, time),
    libraryPrunedBefore: raw.libraryPrunedBefore === undefined ? 0 : time(raw.libraryPrunedBefore),
    playlists: parsePlaylists(raw.playlists), mixes: parseMixes(raw.mixes),
    settings: parseSettings(raw.settings), settingsUpdatedAt: time(raw.settingsUpdatedAt),
    ...(raw.aiSongs === undefined ? {} : { aiSongs: readAiSongs(raw.aiSongs, true) }) };
}

/** Project only portable application data. Credentials and caches never enter this object. */
export function createVaultSnapshot(data: LocalData, now = Date.now()): VaultData {
  const library = data.library.map(portableLibraryEntry);
  const { deleted, prunedBefore } = pruneLibraryTombstones(data.libraryDeleted ?? {}, data.libraryPrunedBefore, now);
  const playlists: PlaylistStore = { prunedBefore: data.playlists.prunedBefore, deleted: { ...data.playlists.deleted },
    items: Object.fromEntries(Object.entries(data.playlists.items).map(([key, item]) => [key, {
      id: item.id, name: item.name, createdAt: item.createdAt, updatedAt: item.updatedAt,
      tracks: item.tracks.map(portableTrack), visibility: "private",
      ...(item.description === undefined ? {} : { description: item.description }),
    }])) };
  const store = data.mixStore ?? migrateMixStore(data.mixes, data.mixTracks);
  const mixes: MixStore = { prunedBefore: store.prunedBefore, deleted: { ...store.deleted },
    items: Object.fromEntries(Object.entries(store.items).map(([key, mix]) => [key, {
      id: mix.id, name: mix.name, createdAt: mix.createdAt, updatedAt: mix.updatedAt ?? mix.createdAt,
      members: [...mix.members], trackKeys: [...mix.trackKeys], ai: mix.ai,
      ...(mix.description === undefined ? {} : { description: mix.description }),
      ...(mix.snapshot === undefined ? {} : { snapshot: { count: mix.snapshot.count,
        tracks: Object.fromEntries(Object.entries(mix.snapshot.tracks).map(([id, track]) => [id, portableTrack(track)])) } }),
    }])) };
  return parseVaultData({ schema: VAULT_SCHEMA, library, libraryDeleted: deleted, libraryPrunedBefore: prunedBefore, playlists, mixes,
    settings: portableVaultSettings(data.settings),
    settingsUpdatedAt: data.settingsUpdatedAt ?? 0, aiSongs: data.aiSongs });
}
