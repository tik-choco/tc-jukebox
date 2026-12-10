import type { LibraryEntry, Track, Vec3 } from "../core/types";
import { resolveTag } from "../core/tag-vocabulary";
import { knownTrackPosition } from "../core/features";
import { mergePlaylists, prunePlaylistTombstones } from "./playlists";
import type { PlaylistStore } from "./playlists";
import { normalizeMusicSearch, trackOrigin } from "./music-search";

/** Inclusive bounds on the energy, mood and sound axes. Selection compares them clamped to -1..1. */
export type SmartAxisField = "energyMin" | "energyMax" | "moodMin" | "moodMax" | "soundMin" | "soundMax";
export const SMART_AXIS_FIELDS: Readonly<Record<SmartAxisField, readonly [axis: 0 | 1 | 2, bound: "min" | "max"]>> = {
  energyMin: [0, "min"], energyMax: [0, "max"], moodMin: [1, "min"], moodMax: [1, "max"], soundMin: [2, "min"], soundMax: [2, "max"],
};
export const isSmartAxisField = (field: string): field is SmartAxisField => Object.hasOwn(SMART_AXIS_FIELDS, field);
export type SmartField = "tag" | "tagNot" | "liked" | "excludeDisliked" | "playsMin" | "playsMax" | "addedWithinDays" | "source" | "title" | "artist"
  | SmartAxisField;
/** A rule field written by a newer version. It is stored unchanged and never matches a track. */
export type UnknownSmartField = string & { readonly unknownSmartField: true };
/** A mode, sort or source value written by a newer version, stored unchanged. */
export type UnknownSmartValue = string & { readonly unknownSmartValue: true };
export interface SmartRule { field: SmartField | UnknownSmartField; value: string | number | boolean }
export type SmartSort = "added-desc" | "added-asc" | "plays-desc" | "plays-asc" | "random";
export const SMART_SORTS: readonly SmartSort[] = ["added-desc", "added-asc", "plays-desc", "plays-asc", "random"];
export const SMART_TRACK_LIMIT = 500;
/**
 * Values from newer versions are kept so that saving here never rewrites them: an unknown mode selects nothing,
 * an unknown sort falls back to "added-desc", and a limit above SMART_TRACK_LIMIT is capped when selecting.
 * Unknown extra properties validated by parseSmartDefinition are carried along at runtime but not typed here.
 */
export interface SmartDefinition {
  mode: "and" | "or" | UnknownSmartValue;
  rules: SmartRule[];
  sort: SmartSort | UnknownSmartValue;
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
/**
 * A rule is false when it cannot be evaluated: axis rules on a track without a dictionary position,
 * and rules from a newer version. AND lists therefore leave such tracks out; OR lists keep them when another rule matches.
 */
function matches(entry: LibraryEntry, rule: SmartRule, now: number, position: () => Vec3 | undefined): boolean {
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
  if (!isSmartAxisField(rule.field)) return false;
  // Only dictionary positions count; hashed projections carry no meaning on these axes.
  const point = position();
  if (!point || typeof value !== "number" || !Number.isFinite(value)) return false;
  const [axis, bound] = SMART_AXIS_FIELDS[rule.field];
  // Stored bounds may lie outside -1..1 (kept for newer versions); compare them clamped, with a small tolerance for averaged positions.
  const limit = Math.min(1, Math.max(-1, value));
  return bound === "min" ? point[axis] >= limit - AXIS_TOLERANCE : point[axis] <= limit + AXIS_TOLERANCE;
}
const AXIS_TOLERANCE = 1e-9;
/**
 * Library entries that satisfy the definition's rules, in library order. An AND list whose lower bound exceeds its upper bound
 * on one axis simply matches nothing. `positionOf` lets callers share knownTrackPosition results across several definitions.
 */
export function smartMatches(definition: SmartDefinition, library: readonly LibraryEntry[], now = Date.now(),
  positionOf: (entry: LibraryEntry) => Vec3 | undefined = entry => knownTrackPosition(entry.track)): LibraryEntry[] {
  if (definition.mode !== "and" && definition.mode !== "or") return [];
  const rules = definition.rules.map(rule => typeof rule.value === "string"
    ? { ...rule, value: rule.field === "tag" || rule.field === "tagNot" ? tagValue(rule.value) : normalize(rule.value) } : rule);
  return library.filter(entry => {
    let known: { position: Vec3 | undefined } | undefined;
    const position = () => (known ??= { position: positionOf(entry) }).position;
    return definition.mode === "and"
      ? rules.every(rule => matches(entry, rule, now, position)) : rules.some(rule => matches(entry, rule, now, position));
  });
}
function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  return result >>> 0;
}
export function resolveSmartPlaylist(playlist: SmartPlaylist, library: readonly LibraryEntry[], now = Date.now()): Track[] {
  const { definition } = playlist;
  const selected = smartMatches(definition, library, now);
  const sort: SmartSort = (SMART_SORTS as readonly string[]).includes(definition.sort) ? definition.sort as SmartSort : "added-desc";
  const hashes = sort === "random" ? new Map(selected.map(entry => [entry, hash(`${playlist.id}:${entry.track.id}`)])) : undefined;
  const key = (entry: LibraryEntry) => hashes ? hashes.get(entry)!
    : sort.startsWith("plays") ? entry.plays : entry.addedAt;
  const direction = sort.endsWith("desc") ? -1 : 1;
  selected.sort((left, right) => direction * (key(left) - key(right)) || left.track.id.localeCompare(right.track.id));
  return selected.slice(0, Math.min(definition.limit, SMART_TRACK_LIMIT)).map(entry => entry.track);
}
