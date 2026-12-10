import { localizedError } from "./localized-message";
import { isSmartAxisField } from "./smart-playlists";
import type { SmartDefinition, SmartField, SmartPlaylist, SmartPlaylistStore, SmartRule, UnknownSmartField, UnknownSmartValue } from "./smart-playlists";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw localizedError("vaultErrorSmartFormat");
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw localizedError("vaultErrorSmartFields");
}
export function smartText(value: unknown, maximum = 80): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) throw localizedError("vaultErrorSmartText", maximum);
  return value.trim();
}
function number(value: unknown, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > maximum) throw localizedError("vaultErrorSmartNumber");
  return value;
}
/** Identifiers written by newer versions: a letter, then letters, digits, "_" or "-", 64 characters at most. */
function futureIdentifier(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
}
/** Enumerated values (mode, sort, source) written by newer versions. */
const futureToken = (value: unknown): value is UnknownSmartValue => typeof value === "string" && /^[a-z0-9-]{1,32}$/.test(value);
/** Primitive values written by newer versions. */
const futureValue = (value: unknown): value is string | number | boolean =>
  typeof value === "boolean" || typeof value === "number" && Number.isFinite(value) || typeof value === "string" && value.length <= 200;
const DEFINITION_FIELDS = ["mode", "rules", "sort", "limit"];
/**
 * Validates a definition without rewriting what a newer version may have written: unknown rules, an unknown mode, sort or source,
 * a limit above SMART_TRACK_LIMIT, unknown axis bounds outside -1..1 and up to 8 unknown primitive properties are kept as they are.
 * resolveSmartPlaylist treats them as not matching (or caps / falls back). The rule count, types and lengths stay bounded.
 */
export function parseSmartDefinition(value: unknown): SmartDefinition {
  const raw = object(value);
  const extras = Object.keys(raw).filter(key => !DEFINITION_FIELDS.includes(key));
  if (extras.length > 8 || extras.some(key => !futureIdentifier(key) || !futureValue(raw[key]))) throw localizedError("vaultErrorSmartFields");
  if (raw.mode !== "and" && raw.mode !== "or" && !futureToken(raw.mode)) throw localizedError("vaultErrorSmartMode");
  if (!futureToken(raw.sort)) throw localizedError("vaultErrorSmartSort");
  if (!Array.isArray(raw.rules) || raw.rules.length < 1 || raw.rules.length > 20) throw localizedError("vaultErrorSmartRuleCount");
  const rules = raw.rules.map((value): SmartRule => {
    const rule = object(value);
    fields(rule, ["field", "value"]);
    const field = rule.field;
    if (typeof field !== "string") throw localizedError("vaultErrorSmartRule");
    if (["tag", "tagNot", "title", "artist"].includes(field)) return { field: field as SmartField, value: smartText(rule.value, 200) };
    if (field === "liked" || field === "excludeDisliked") {
      if (typeof rule.value !== "boolean") throw localizedError("vaultErrorSmartBoolean");
      return { field, value: rule.value };
    }
    if (field === "playsMin" || field === "playsMax" || field === "addedWithinDays") {
      return { field, value: number(rule.value, field === "addedWithinDays" ? 36500 : 1_000_000_000) };
    }
    if (isSmartAxisField(field)) {
      // Kept as written; selection clamps it to -1..1. Rounding for display belongs to the editor.
      if (typeof rule.value !== "number" || !Number.isFinite(rule.value)) throw localizedError("vaultErrorSmartNumber");
      return { field, value: rule.value };
    }
    if (field === "source") {
      // Unknown sources from newer versions never equal a track's origin.
      if (futureToken(rule.value)) return { field, value: rule.value };
      throw localizedError("vaultErrorSmartRule");
    }
    if (futureIdentifier(field) && futureValue(rule.value)) return { field: field as UnknownSmartField, value: rule.value };
    throw localizedError("vaultErrorSmartRule");
  });
  const limit = number(raw.limit, Number.MAX_SAFE_INTEGER);
  if (!limit) throw localizedError("vaultErrorSmartTrackLimit");
  return { ...Object.fromEntries(extras.map(key => [key, raw[key]])), mode: raw.mode, rules, sort: raw.sort, limit };
}
export function parseSmartPlaylist(value: unknown, key?: string): SmartPlaylist {
  const raw = object(value);
  fields(raw, ["id", "name", "definition", "createdAt", "updatedAt", "visibility"]);
  const id = smartText(raw.id, 200);
  if (["__proto__", "constructor", "prototype"].includes(id) || key !== undefined && id !== key || raw.visibility !== "private") throw localizedError("vaultErrorSmartIdOrVisibility");
  const createdAt = number(raw.createdAt, Number.MAX_SAFE_INTEGER);
  const updatedAt = number(raw.updatedAt, Number.MAX_SAFE_INTEGER);
  if (updatedAt < createdAt) throw localizedError("vaultErrorSmartUpdatedAt");
  return { id, name: smartText(raw.name), definition: parseSmartDefinition(raw.definition), createdAt, updatedAt, visibility: "private" };
}
export function parseSmartPlaylists(value: unknown): SmartPlaylistStore {
  const raw = object(value);
  fields(raw, ["items", "deleted", "prunedBefore"]);
  const items = Object.entries(object(raw.items));
  const deleted = Object.entries(object(raw.deleted));
  if (items.length > 200 || deleted.length > 20000) throw localizedError("vaultErrorSmartCount");
  return { items: Object.fromEntries(items.map(([id, value]) => [id, parseSmartPlaylist(value, id)])),
    deleted: Object.fromEntries(deleted.map(([id, value]) => {
      if (["__proto__", "constructor", "prototype"].includes(id)) throw localizedError("vaultErrorSmartId");
      return [smartText(id, 200), number(value, Number.MAX_SAFE_INTEGER)];
    })), prunedBefore: number(raw.prunedBefore, Number.MAX_SAFE_INTEGER) };
}
