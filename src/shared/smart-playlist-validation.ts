import { localizedError } from "./localized-message";
import type { SmartDefinition, SmartField, SmartPlaylist, SmartPlaylistStore, SmartRule } from "./smart-playlists";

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
export function parseSmartDefinition(value: unknown): SmartDefinition {
  const raw = object(value);
  fields(raw, ["mode", "rules", "sort", "limit"]);
  if (raw.mode !== "and" && raw.mode !== "or") throw localizedError("vaultErrorSmartMode");
  if (typeof raw.sort !== "string" || !["added-desc", "added-asc", "plays-desc", "plays-asc", "random"].includes(raw.sort)) throw localizedError("vaultErrorSmartSort");
  if (!Array.isArray(raw.rules) || raw.rules.length < 1 || raw.rules.length > 20) throw localizedError("vaultErrorSmartRuleCount");
  const rules = raw.rules.map((value): SmartRule => {
    const rule = object(value);
    fields(rule, ["field", "value"]);
    const field = rule.field as SmartField;
    if (["tag", "tagNot", "title", "artist"].includes(field)) return { field, value: smartText(rule.value, 200) };
    if (field === "liked" || field === "excludeDisliked") {
      if (typeof rule.value !== "boolean") throw localizedError("vaultErrorSmartBoolean");
      return { field, value: rule.value };
    }
    if (field === "playsMin" || field === "playsMax" || field === "addedWithinDays") {
      return { field, value: number(rule.value, field === "addedWithinDays" ? 36500 : 1_000_000_000) };
    }
    if (field === "source" && typeof rule.value === "string" && ["youtube", "spotify", "ai"].includes(rule.value)) return { field, value: rule.value };
    throw localizedError("vaultErrorSmartRule");
  });
  const limit = number(raw.limit, 500);
  if (!limit) throw localizedError("vaultErrorSmartTrackLimit");
  return { mode: raw.mode, rules, sort: raw.sort as SmartDefinition["sort"], limit };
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
