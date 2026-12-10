import { localizedError } from "./localized-message";
import { validatePlaylistTrack } from "../background/playlist-validation";
import type { LibraryEntry } from "../core/types";
import { MIX_COUNTS } from "./mixes";
import type { Mix, MixCount, MixStore } from "./mixes";
import type { Playlist, PlaylistStore } from "./playlists";
import { normalizeOverlaySite } from "./storage";
import { VAULT_SETTING_FIELDS } from "./vault-settings-fields";

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw localizedError("vaultErrorDataFormat");
  return value as Record<string, unknown>;
}

export function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw localizedError("vaultErrorDataFields");
}

export function text(value: unknown, max = 200): string {
  if (typeof value !== "string" || value.length > max) throw localizedError("vaultErrorDataText");
  return value;
}

export function time(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw localizedError("vaultErrorDataNumber");
  return value;
}

export function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw localizedError("vaultErrorDataSetting");
  return value;
}

export function array(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw localizedError("vaultErrorDataCount");
  return value;
}

export function record<T>(value: unknown, max: number, parse: (raw: unknown, key: string) => T): Record<string, T> {
  const entries = Object.entries(object(value));
  if (entries.length > max) throw localizedError("vaultErrorDataCount");
  return Object.fromEntries(entries.map(([key, raw]) => {
    if (!key || key.length > 500 || ["__proto__", "constructor", "prototype"].includes(key)) throw localizedError("vaultErrorDataId");
    return [key, parse(raw, key)];
  }));
}

export function parseLibrary(value: unknown): LibraryEntry[] {
  return array(value, 10000).map(raw => {
    const item = object(raw);
    fields(item, ["track", "aliasKeys", "liked", "disliked", "plays", "skips", "addedAt", "updatedAt", "lastPlayedAt", "shared", "friendHidden"]);
    const entry: LibraryEntry = {
      track: parseTrack(item.track), liked: boolean(item.liked), disliked: boolean(item.disliked),
      plays: time(item.plays), skips: time(item.skips), addedAt: time(item.addedAt), updatedAt: time(item.updatedAt),
      shared: boolean(item.shared),
    };
    if (entry.updatedAt! < entry.addedAt) throw localizedError("vaultErrorDataUpdatedAt");
    if (item.aliasKeys !== undefined) entry.aliasKeys = array(item.aliasKeys, 16).map(value => text(value, 500));
    if (item.lastPlayedAt !== undefined) entry.lastPlayedAt = time(item.lastPlayedAt);
    if (item.friendHidden !== undefined) entry.friendHidden = boolean(item.friendHidden);
    return entry;
  });
}

function parseTrack(value: unknown) {
  const raw = object(value);
  fields(raw, ["id", "title", "artist", "youtubeId", "spotifyId", "artwork", "durationSec", "tags", "localAudioId"]);
  return validatePlaylistTrack(raw);
}

function baseItem(item: Record<string, unknown>, key: string) {
  const id = text(item.id);
  const createdAt = time(item.createdAt);
  const updatedAt = time(item.updatedAt);
  if (id !== key || updatedAt < createdAt) throw localizedError("vaultErrorDataIdOrTime");
  return { id, name: text(item.name, 80), createdAt, updatedAt,
    ...(item.description === undefined ? {} : { description: text(item.description, 300) }) };
}

export function parsePlaylists(value: unknown): PlaylistStore {
  const store = object(value);
  fields(store, ["items", "deleted", "prunedBefore"]);
  const items = record(store.items, 200, (raw, key): Playlist => {
    const item = object(raw);
    fields(item, ["id", "name", "description", "createdAt", "updatedAt", "tracks", "visibility"]);
    if (item.visibility !== undefined && item.visibility !== "private") throw localizedError("vaultErrorDataVisibility");
    return { ...baseItem(item, key), tracks: array(item.tracks, 500).map(parseTrack), visibility: "private" };
  });
  return { items, deleted: record(store.deleted, 20000, time), prunedBefore: time(store.prunedBefore) };
}

export function parseMixes(value: unknown): MixStore {
  const store = object(value);
  fields(store, ["items", "deleted", "prunedBefore"]);
  const items = record(store.items, 200, (raw, key): Mix => {
    const item = object(raw);
    fields(item, ["id", "name", "description", "createdAt", "updatedAt", "members", "trackKeys", "ai", "snapshot"]);
    const mix: Mix = { ...baseItem(item, key), members: array(item.members, 200).map(value => text(value, 500)),
      trackKeys: array(item.trackKeys, 500).map(value => text(value, 500)), ai: boolean(item.ai) };
    if (item.snapshot !== undefined) {
      const snapshot = object(item.snapshot);
      fields(snapshot, ["count", "tracks"]);
      if (!MIX_COUNTS.includes(snapshot.count as MixCount)) throw localizedError("vaultErrorDataMixCount");
      mix.snapshot = { count: snapshot.count as MixCount, tracks: record(snapshot.tracks, 500, parseTrack) };
      if (mix.trackKeys.some(id => !Object.hasOwn(mix.snapshot!.tracks, id))) throw localizedError("vaultErrorDataTrackMissing");
    }
    return mix;
  });
  return { items, deleted: record(store.deleted, 20000, time), prunedBefore: time(store.prunedBefore) };
}

export function parseSettings(value: unknown) {
  const settings = object(value);
  fields(settings, VAULT_SETTING_FIELDS.map(({ key }) => key));
  const overlayHiddenSites = array(settings.overlayHiddenSites, 200).map(value => {
    const site = text(value, 253);
    if (normalizeOverlaySite(site) !== site) throw localizedError("vaultErrorDataSite");
    return site;
  });
  return { overlayEnabled: boolean(settings.overlayEnabled), overlayHiddenSites, showDeveloperInfo: boolean(settings.showDeveloperInfo) };
}
