import { parseRadioSeed } from "../background/radio";
import { localizedError } from "./localized-message";
import { isMoodPresetId } from "./mood-presets";
import { RADIO_STATION_STORE_LIMIT, radioStationName } from "./radio-stations";
import type { RadioStation, RadioStationSeed, RadioStationStore, UnknownRadioStationSeed } from "./radio-stations";

const RESERVED = ["__proto__", "constructor", "prototype"];
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw localizedError("vaultErrorRadioFormat");
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw localizedError("vaultErrorRadioFormat");
}
function identifier(value: unknown, maximum = 200): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || value !== value.trim() || RESERVED.includes(value)) {
    throw localizedError("vaultErrorRadioFormat");
  }
  return value;
}
function time(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw localizedError("vaultErrorRadioFormat");
  return value;
}
/** Identifiers written by newer versions: a letter, then letters, digits, "_" or "-", 64 characters at most. */
function futureIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) && !RESERVED.includes(value);
}
/** Plain JSON written by newer versions, bounded in depth, length and keys. */
function futureJson(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length <= 2000;
  if (depth >= 4 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.length <= 100 && value.every(item => futureJson(item, depth + 1));
  const entries = Object.entries(value);
  return Object.getPrototypeOf(value) === Object.prototype && entries.length <= 32
    && entries.every(([key, item]) => !RESERVED.includes(key) && key.length <= 64 && futureJson(item, depth + 1));
}
const SEED_FIELDS: Record<string, readonly string[]> = {
  track: ["kind", "track"], artist: ["kind", "artist"], taste: ["kind"], preset: ["kind", "id"],
};
/**
 * Validates a starting point. Known kinds are checked as strictly as a radio start, and a track keeps only its catalog
 * details (no plays, dates or likes). A kind or preset from a newer version is kept as written so that syncing never fails
 * on it; such a station is listed but cannot start in this version.
 */
export function parseRadioStationSeed(value: unknown): RadioStationSeed {
  const raw = object(value);
  const kind = raw.kind;
  if (typeof kind === "string" && Object.hasOwn(SEED_FIELDS, kind)) {
    // Like smart playlist definitions: up to 8 extra properties from a newer version are kept as written.
    const extraKeys = Object.keys(raw).filter(key => !SEED_FIELDS[kind].includes(key));
    if (extraKeys.length > 8 || extraKeys.some(key => !futureIdentifier(key) || !futureJson(raw[key]))) throw localizedError("vaultErrorRadioSeed");
    const extras = Object.fromEntries(extraKeys.map(key => [key, structuredClone(raw[key])]));
    if (JSON.stringify(extras).length > 8192) throw localizedError("vaultErrorRadioSeed");
    const known = Object.fromEntries(SEED_FIELDS[kind].filter(key => Object.hasOwn(raw, key)).map(key => [key, raw[key]]));
    if (kind === "preset" && !isMoodPresetId(raw.id)) {
      if (!futureIdentifier(raw.id)) throw localizedError("vaultErrorRadioSeed");
      return { ...extras, kind: "preset", id: raw.id } as unknown as UnknownRadioStationSeed;
    }
    let seed: RadioStationSeed;
    try { seed = parseRadioSeed(known); } catch { throw localizedError("vaultErrorRadioSeed"); }
    return { ...extras, ...seed } as RadioStationSeed;
  }
  const keys = Object.keys(raw);
  if (!futureIdentifier(kind) || keys.length > 16 || keys.some(key => !futureIdentifier(key))
    || !futureJson(raw) || JSON.stringify(raw).length > 8192) throw localizedError("vaultErrorRadioSeed");
  return structuredClone(raw) as UnknownRadioStationSeed;
}
export function parseRadioStation(value: unknown, key?: string): RadioStation {
  const raw = object(value);
  fields(raw, ["id", "name", "seed", "createdAt", "updatedAt"]);
  const id = identifier(raw.id);
  if (key !== undefined && id !== key) throw localizedError("vaultErrorRadioFormat");
  const createdAt = time(raw.createdAt);
  const updatedAt = time(raw.updatedAt);
  if (updatedAt < createdAt) throw localizedError("vaultErrorRadioFormat");
  return { id, name: radioStationName(raw.name), seed: parseRadioStationSeed(raw.seed), createdAt, updatedAt };
}
export function parseRadioStations(value: unknown): RadioStationStore {
  const raw = object(value);
  fields(raw, ["items", "deleted", "prunedBefore"]);
  const items = Object.entries(object(raw.items));
  const deleted = Object.entries(object(raw.deleted));
  if (items.length > RADIO_STATION_STORE_LIMIT || deleted.length > 20000) throw localizedError("vaultErrorRadioCount");
  return {
    items: Object.fromEntries(items.map(([id, item]) => [id, parseRadioStation(item, id)])),
    deleted: Object.fromEntries(deleted.map(([id, deletedAt]) => [identifier(id), time(deletedAt)])),
    prunedBefore: time(raw.prunedBefore),
  };
}
