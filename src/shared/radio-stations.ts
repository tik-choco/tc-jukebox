import { normalizeTag } from "../core/features";
import type { RadioSeed } from "../core/radio";
import { localizedError } from "./localized-message";
import { isMoodPresetId } from "./mood-presets";
import { mergeRecordStores, pruneRecordStore } from "./record-store";
import type { RecordStore } from "./record-store";

// Saved radio stations: only a name and a starting point. Played history, the queue and positions are never stored.
/** Stations a listener can create. */
export const RADIO_STATION_LIMIT = 50;
/**
 * Stations accepted when reading or merging (as for smart playlists). Two devices may each reach RADIO_STATION_LIMIT
 * before they sync, so a merged store may hold more; creating stays blocked until it is back under RADIO_STATION_LIMIT.
 */
export const RADIO_STATION_STORE_LIMIT = 200;
export const RADIO_STATION_NAME_MAX = 80;

/**
 * A starting point written by a newer version (an unknown kind or preset). It is kept unchanged but cannot start here.
 * A known kind may also carry up to 8 extra properties from a newer version; they are kept and left out when starting.
 */
export type UnknownRadioStationSeed = { readonly kind: string & { readonly unknownRadioSeed: true }; readonly [key: string]: unknown };
export type RadioStationSeed = RadioSeed | UnknownRadioStationSeed;
export interface RadioStation {
  id: string;
  name: string;
  seed: RadioStationSeed;
  createdAt: number;
  updatedAt: number;
}
export type RadioStationStore = RecordStore<RadioStation>;
export const emptyRadioStations = (): RadioStationStore => ({ items: {}, deleted: {}, prunedBefore: 0 });

export function mergeRadioStations(local: RadioStationStore, remote: RadioStationStore): RadioStationStore {
  return mergeRecordStores(local, remote);
}
export function pruneRadioStations(store: RadioStationStore, now = Date.now()): RadioStationStore {
  return pruneRecordStore(store, now);
}

const cleanName = (value: unknown): string => typeof value === "string" ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, "").trim() : "";
/** Removes control characters and surrounding spaces; the result must have 1 to 80 characters. */
export function radioStationName(value: unknown): string {
  const name = cleanName(value);
  if (!name || name.length > RADIO_STATION_NAME_MAX) throw localizedError("radioStationNameInvalid", RADIO_STATION_NAME_MAX);
  return name;
}
/** A default name (built from a title or artist of any length) cut to 80 characters without splitting a character or emoji. */
export function truncatedRadioStationName(value: unknown): string {
  const name = cleanName(value);
  if (name.length <= RADIO_STATION_NAME_MAX) return radioStationName(name);
  let result = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name)) {
    if (result.length + segment.length > RADIO_STATION_NAME_MAX) break;
    result += segment;
  }
  return radioStationName(result);
}

/**
 * The known part of a seed this version can start, or undefined for a starting point written by a newer version.
 * Extra properties from a newer version are left out.
 */
export function startableRadioSeed(seed: RadioStationSeed): RadioSeed | undefined {
  const known = seed as RadioSeed;
  switch (known.kind) {
    case "track": return { kind: "track", track: known.track };
    case "artist": return { kind: "artist", artist: known.artist };
    case "taste": return { kind: "taste" };
    case "preset": return isMoodPresetId(known.id) ? { kind: "preset", id: known.id } : undefined;
  }
  return undefined;
}

/** Identifies stations with the same starting point, so the same radio is not saved twice. */
export function radioSeedKey(seed: RadioStationSeed): string {
  const known = startableRadioSeed(seed);
  if (!known) return `unknown:${JSON.stringify(seed)}`;
  switch (known.kind) {
    case "track": return `track:${known.track.id}`;
    case "artist": return `artist:${normalizeTag(known.artist)}`;
    case "preset": return `preset:${known.id}`;
    case "taste": return "taste";
  }
}

/** Stations in the order they are listed: newest first. */
export function radioStationList(store: RadioStationStore | undefined): RadioStation[] {
  return Object.values(store?.items ?? {}).sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id));
}
