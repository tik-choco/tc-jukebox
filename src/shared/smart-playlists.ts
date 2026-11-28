import type { LibraryEntry, Track } from "../core/types";
import { resolveTag } from "../core/tag-vocabulary";
import { mergePlaylists, prunePlaylistTombstones } from "./playlists";
import type { PlaylistStore } from "./playlists";
import { normalizeMusicSearch, trackOrigin } from "./music-search";

export type SmartField = "tag" | "tagNot" | "liked" | "excludeDisliked" | "playsMin" | "playsMax" | "addedWithinDays" | "source" | "title" | "artist";
export interface SmartRule { field: SmartField; value: string | number | boolean }
export interface SmartDefinition {
  mode: "and" | "or";
  rules: SmartRule[];
  sort: "added-desc" | "added-asc" | "plays-desc" | "plays-asc" | "random";
  limit: number;
}
export interface SmartPlaylist {
  id: string;
  name: string;
  definition: SmartDefinition;
  createdAt: number;
  updatedAt: number;
  visibility: "private";
}
export interface SmartPlaylistStore {
  items: Record<string, SmartPlaylist>;
  deleted: Record<string, number>;
  prunedBefore: number;
}
export const emptySmartPlaylists = (): SmartPlaylistStore => ({ items: {}, deleted: {}, prunedBefore: 0 });

// Reuse the ordinary playlist conflict, restoration and expiry rules without persisting tracks.
function playlistStore(store: SmartPlaylistStore): PlaylistStore {
  return { ...store, items: Object.fromEntries(Object.entries(store.items).map(([id, item]) => [id, { ...item, tracks: [] }])) };
}
function smartStore(store: PlaylistStore): SmartPlaylistStore {
  return { ...store, items: Object.fromEntries(Object.entries(store.items).map(([id, item]) => {
    const { tracks: _tracks, ...smart } = item as typeof item & SmartPlaylist;
    return [id, smart];
  })) };
}
export function mergeSmartPlaylists(local: SmartPlaylistStore, remote: SmartPlaylistStore): SmartPlaylistStore {
  const bound = (store: SmartPlaylistStore, other: SmartPlaylistStore) => ({ ...store,
    items: Object.fromEntries(Object.entries(store.items).filter(([id, item]) => Object.hasOwn(other.items, id) || item.updatedAt >= other.prunedBefore)) });
  return smartStore(mergePlaylists(playlistStore(bound(local, remote)), playlistStore(bound(remote, local))));
}
export function pruneSmartPlaylists(store: SmartPlaylistStore, now = Date.now()): SmartPlaylistStore {
  return smartStore(prunePlaylistTombstones(playlistStore(store), now));
}

const normalize = normalizeMusicSearch;
function tagValue(raw: string): string {
  return normalize(resolveTag(raw).canonical ?? raw);
}
const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
function tagMatches(raw: string, condition: string): boolean {
  const tag = tagValue(raw);
  return japanese.test(condition) || japanese.test(tag) ? tag === condition : tag.includes(condition);
}
function matches(entry: LibraryEntry, rule: SmartRule, now: number): boolean {
  const value = rule.value;
  switch (rule.field) {
    case "tag": return entry.track.tags.some(tag => tagMatches(tag, String(value)));
    case "tagNot": return !entry.track.tags.some(tag => tagMatches(tag, String(value)));
    case "liked": return entry.liked === value;
    case "excludeDisliked": return value !== true || !entry.disliked;
    case "playsMin": return entry.plays >= Number(value);
    case "playsMax": return entry.plays <= Number(value);
    case "addedWithinDays": return entry.addedAt >= now - Number(value) * 86_400_000;
    case "source": return trackOrigin(entry.track, entry.source) === value;
    case "title": return normalize(entry.track.title).includes(String(value));
    case "artist": return normalize(entry.track.artist).includes(String(value));
  }
}
function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  return result >>> 0;
}
export function resolveSmartPlaylist(playlist: SmartPlaylist, library: readonly LibraryEntry[], now = Date.now()): Track[] {
  const { definition } = playlist;
  const rules = definition.rules.map(rule => typeof rule.value === "string"
    ? { ...rule, value: rule.field === "tag" || rule.field === "tagNot" ? tagValue(rule.value) : normalize(rule.value) } : rule);
  const selected = library.filter(entry => definition.mode === "and"
    ? rules.every(rule => matches(entry, rule, now)) : rules.some(rule => matches(entry, rule, now)));
  const hashes = definition.sort === "random" ? new Map(selected.map(entry => [entry, hash(`${playlist.id}:${entry.track.id}`)])) : undefined;
  const key = (entry: LibraryEntry) => hashes ? hashes.get(entry)!
    : definition.sort.startsWith("plays") ? entry.plays : entry.addedAt;
  const direction = definition.sort.endsWith("desc") ? -1 : 1;
  selected.sort((left, right) => direction * (key(left) - key(right)) || left.track.id.localeCompare(right.track.id));
  return selected.slice(0, definition.limit).map(entry => entry.track);
}
