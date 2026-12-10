import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../src/core/types";
import type { SmartDefinition, SmartPlaylist, SmartRule } from "../src/shared/smart-playlists";
import { emptySmartPlaylists, mergeSmartPlaylists, resolveSmartPlaylist } from "../src/shared/smart-playlists";
import { parseSmartDefinition, parseSmartPlaylist, parseSmartPlaylists } from "../src/shared/smart-playlist-validation";
import { parseSmartVault } from "../src/shared/smart-vault";
import { knownTrackPosition } from "../src/core/features";
import { song } from "./playlist-fixtures";

const now = 100 * 86_400_000;
const library: LibraryEntry[] = [
  { track: { ...song(1), title: "ＡＢＣ カタカナ", artist: "ＴＥＳＴ", tags: ["ＲＯＣＫ"] }, liked: true, disliked: false, plays: 10, skips: 0, addedAt: now - 86_400_000, shared: false },
  { track: { ...song(2), spotifyId: "dummySpotify0000000001", tags: ["jazz"] }, liked: false, disliked: true, plays: 2, skips: 0, addedAt: now - 50 * 86_400_000, shared: false },
  { track: { ...song(3), id: `ai:${"a".repeat(64)}`, localAudioId: `ai:${"a".repeat(64)}`, youtubeId: undefined, tags: ["rock"] }, liked: false, disliked: false, plays: 0, skips: 0, addedAt: now, shared: false },
];
const definition = (rules: SmartRule[], patch: Partial<SmartDefinition> = {}): SmartDefinition => ({ mode: "and", rules, sort: "added-desc", limit: 500, ...patch });
const playlist = (rules: SmartRule[], patch: Partial<SmartDefinition> = {}): SmartPlaylist => ({ id: "dummy-smart", name: "test", visibility: "private", createdAt: 1, updatedAt: 1, definition: definition(rules, patch) });
const ids = (rules: SmartRule[], patch: Partial<SmartDefinition> = {}) => resolveSmartPlaylist(playlist(rules, patch), library, now).map(track => track.id);

describe("smart playlist rules", () => {
  it.each([
    ["tag", "rock", [library[2].track.id, library[0].track.id]],
    ["tagNot", "rock", [library[1].track.id]],
    ["liked", true, [library[0].track.id]],
    ["liked", false, [library[2].track.id, library[1].track.id]],
    ["excludeDisliked", true, [library[2].track.id, library[0].track.id]],
    ["playsMin", 10, [library[0].track.id]],
    ["playsMax", 2, [library[2].track.id, library[1].track.id]],
    ["addedWithinDays", 1, [library[2].track.id, library[0].track.id]],
    ["source", "youtube", [library[0].track.id]],
    ["source", "spotify", [library[1].track.id]],
    ["source", "ai", [library[2].track.id]],
    ["title", "abc かたかな", [library[0].track.id]],
    ["artist", "test", [library[0].track.id]],
  ] as [SmartRule["field"], SmartRule["value"], string[]][])("evaluates %s = %s", (field, value, expected) => {
    expect(ids([{ field, value }])).toEqual(expected);
  });
  it("combines conditions with AND and OR", () => {
    const rules: SmartRule[] = [{ field: "tag", value: "rock" }, { field: "liked", value: true }];
    expect(ids(rules)).toEqual([library[0].track.id]);
    expect(ids(rules, { mode: "or" })).toEqual([library[2].track.id, library[0].track.id]);
  });
  it("resolves aliases on both sides without changing stored rules or track tags", () => {
    const songs = ["lofi", "lo-fi", "rnb", "r&b", "post-rock", "post rock"].map((tag, index) => ({
      ...library[0], track: { ...song(index + 20), tags: [tag] },
    }));
    for (const value of ["lofi", "lo-fi"]) {
      const list = playlist([{ field: "tag", value }]);
      expect(resolveSmartPlaylist(list, songs, now)).toEqual(songs.slice(0, 2).map(entry => entry.track));
      expect(list.definition.rules[0].value).toBe(value);
    }
    expect(resolveSmartPlaylist(playlist([{ field: "tagNot", value: "rnb" }]), songs, now))
      .toEqual([songs[0], songs[1], songs[4], songs[5]].map(entry => entry.track));
    expect(resolveSmartPlaylist(playlist([{ field: "tag", value: "post-rock" }]), songs, now))
      .toEqual(songs.slice(4).map(entry => entry.track));
    expect(songs.map(entry => entry.track.tags[0])).toEqual(["lofi", "lo-fi", "rnb", "r&b", "post-rock", "post rock"]);
  });
  it("keeps literal Latin substrings without using parent links or Japanese substrings", () => {
    const songs = ["rock", "post-rock", "techno", "ブロック", "Custom Mood"].map((tag, index) => ({
      ...library[0], track: { ...song(index + 20), tags: [tag] },
    }));
    const withTag = (value: string) => resolveSmartPlaylist(playlist([{ field: "tag", value }]), songs, now);
    expect(withTag("ロック")).toEqual([songs[0].track, songs[1].track]);
    expect(withTag("electronic")).toEqual([]);
    expect(withTag("ブロ")).toEqual([]);
    expect(withTag("ぶろっく")).toEqual([songs[3].track]);
    expect(withTag("mood")).toEqual([songs[4].track]);
  });
  it("orders by added time and plays and caps the selection", () => {
    const rules: SmartRule[] = [{ field: "playsMin", value: 0 }];
    expect(ids(rules, { sort: "added-asc", limit: 1 })).toEqual([library[1].track.id]);
    expect(ids(rules, { sort: "plays-desc", limit: 2 })).toEqual([library[0].track.id, library[1].track.id]);
    expect(ids(rules, { sort: "plays-asc", limit: 1 })).toEqual([library[2].track.id]);
    expect(ids(rules, { sort: "random" })).toEqual(ids(rules, { sort: "random" }));
    expect(library[0].track.title).toBe("ＡＢＣ カタカナ");
  });
});
describe("smart playlist validation", () => {
  it.each([
    { mode: "AND" }, { mode: 1 }, { sort: ["random"] }, { sort: "a".repeat(33) }, { sort: "Random" }, { limit: 0 }, { limit: 1.5 }, { rules: [] },
    { rules: new Array(21).fill({ field: "liked", value: true }) },
    { rules: [{ field: "liked", value: "true" }] }, { rules: [{ field: "source", value: ["ai"] }] },
    { rules: [{ field: "source", value: "Unknown Source" }] }, { rules: [{ field: "source", value: "a".repeat(33) }] },
    { rules: [{ field: "tag", value: "" }] },
    { rules: [{ field: "tag", value: "a".repeat(201) }] }, { rules: [{ field: "playsMin", value: -1 }] },
    { rules: [{ field: "playsMin", value: Infinity }] }, { rules: [{ field: "playsMax", value: 1.5 }] },
    { rules: [{ field: "playsMax", value: 1_000_000_001 }] }, { rules: [{ field: "addedWithinDays", value: 36501 }] },
    { rules: [{ field: "energyMin", value: "0.5" }] }, { rules: [{ field: "moodMax", value: NaN }] },
    { rules: [{ field: "soundMin", value: Infinity }] }, { rules: [{ field: 1, value: true }] },
    { rules: [{ field: "__proto__", value: true }] }, { rules: [{ field: "constructor", value: true }] },
    { rules: [{ field: "prototype", value: true }] }, { rules: [{ field: "_private", value: true }] },
    { rules: [{ field: "x".repeat(65), value: true }] }, { rules: [{ field: "future rule", value: true }] },
    { rules: [{ field: "futureRule", value: { nested: true } }] }, { rules: [{ field: "futureRule", value: "a".repeat(201) }] },
    { rules: [{ field: "futureRule", value: Infinity }] }, { rules: [{ field: "futureRule", value: true, extra: 1 }] },
    { visibility: { nested: true } }, { "bad key": 1 }, { constructor: 1 }, { prototype: "x" },
    Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`extra${index}`, index])),
  ])("rejects malformed definition %j", patch => {
    expect(() => parseSmartDefinition({ ...definition([{ field: "liked", value: true }]), ...patch })).toThrow();
  });
  it("requires private visibility and matching IDs", () => {
    const item = playlist([{ field: "liked", value: true }]);
    expect(() => parseSmartPlaylist({ ...item, visibility: "friends" })).toThrow();
    expect(() => parseSmartPlaylists({ items: { other: item }, deleted: {}, prunedBefore: 0 })).toThrow();
    expect(parseSmartPlaylist(item)).toEqual(item);
  });
  it("keeps axis bounds as written, even outside -1..1 or crossing each other", () => {
    const rules: SmartRule[] = [{ field: "energyMin", value: -1.5 }, { field: "energyMax", value: 1.5 },
      { field: "moodMin", value: 0.123456 }, { field: "moodMax", value: -0.5 }];
    expect(parseSmartDefinition(definition(rules)).rules).toEqual(rules);
  });
});
describe("smart playlist axis rules", () => {
  const entry = (number: number, tags: string[], patch: Partial<LibraryEntry> = {}): LibraryEntry =>
    ({ track: { ...song(number), tags }, liked: false, disliked: false, plays: 0, skips: 0, addedAt: now - number, shared: false, ...patch });
  const songs = [
    entry(1, ["metal"]), entry(2, ["ambient"]), entry(3, ["dummy-unknown-tag"], { liked: true }), entry(4, []),
    entry(5, ["acoustic", "folk"]), entry(6, ["sad"]),
  ];
  const matched = (rules: SmartRule[], patch: Partial<SmartDefinition> = {}) =>
    resolveSmartPlaylist(playlist(rules, patch), songs, now).map(track => songs.findIndex(item => item.track === track) + 1);

  it("compares the dictionary position on each axis with inclusive bounds", () => {
    expect(matched([{ field: "energyMin", value: 0.4 }])).toEqual([1]);
    expect(matched([{ field: "energyMax", value: -0.9 }])).toEqual([2]);
    expect(matched([{ field: "moodMax", value: -0.5 }])).toEqual([6]);
    expect(matched([{ field: "soundMax", value: -0.9 }])).toEqual([5]);
    expect(matched([{ field: "soundMin", value: 0.5 }, { field: "moodMin", value: -0.1 }])).toEqual([2]);
  });
  it("clamps stored bounds to -1..1 when selecting and tolerates rounding in averaged positions", () => {
    expect(matched([{ field: "energyMin", value: -5 }])).toEqual([1, 2, 5, 6]);
    expect(matched([{ field: "energyMax", value: 5 }])).toEqual([1, 2, 5, 6]);
    expect(matched([{ field: "energyMin", value: 5 }])).toEqual([]);
    const mixed = [entry(7, ["sad", "j-pop"])];
    const mood = knownTrackPosition(mixed[0].track)![1];
    for (const field of ["moodMin", "moodMax"] as const) {
      expect(resolveSmartPlaylist(playlist([{ field, value: -0.175 }]), mixed, now)).toHaveLength(1);
      expect(resolveSmartPlaylist(playlist([{ field, value: mood }]), mixed, now)).toHaveLength(1);
    }
  });
  it("selects nothing when an AND list's lower bound exceeds its upper bound, but OR selects both ends", () => {
    const rules: SmartRule[] = [{ field: "energyMin", value: 0.5 }, { field: "energyMax", value: -0.5 }];
    expect(matched(rules)).toEqual([]);
    expect(matched(rules, { mode: "or" })).toEqual([1, 2]);
  });
  // Specification: a track whose tags have no dictionary position fails every axis rule, whatever its hashed projection is.
  // AND lists leave it out; OR lists include it only through another rule.
  it("treats axis rules as false for tracks without a dictionary position", () => {
    expect(knownTrackPosition(songs[2].track)).toBeUndefined();
    expect(knownTrackPosition(songs[3].track)).toBeUndefined();
    expect(matched([{ field: "energyMin", value: -1 }])).toEqual([1, 2, 5, 6]);
    expect(matched([{ field: "energyMax", value: 1 }, { field: "liked", value: true }])).toEqual([]);
    expect(matched([{ field: "energyMin", value: 0.4 }, { field: "liked", value: true }], { mode: "or" })).toEqual([1, 3]);
  });
});
describe("smart playlist rules from newer versions", () => {
  const future = { field: "tempoMin", value: 120 } as unknown as SmartRule;
  it("keeps unknown rules through validation, storage and vault merges", () => {
    const item = playlist([future, { field: "liked", value: true }]);
    expect(parseSmartDefinition(item.definition)).toEqual(item.definition);
    const store = { items: { [item.id]: item }, deleted: {}, prunedBefore: 0 };
    expect(parseSmartPlaylists(store)).toEqual(store);
    expect(parseSmartVault(mergeSmartPlaylists(emptySmartPlaylists(), parseSmartVault(store)))).toEqual(store);
    for (const value of [true, "text", -1.5]) {
      for (const field of ["laterRule2", "later_rule", "later-rule", "L".repeat(64)]) {
        expect(parseSmartDefinition(definition([{ field, value } as unknown as SmartRule])).rules).toEqual([{ field, value }]);
      }
    }
  });
  it("keeps unknown modes, sorts, sources, large limits and extra properties", () => {
    const raw = { ...definition([{ field: "source", value: "local-file-2" }], { mode: "most" as never, sort: "energy-desc" as never, limit: 2000 }),
      shuffleSeed: 7, note: "dummy", strict: true };
    expect(parseSmartDefinition(raw)).toEqual(raw);
    const item = { ...playlist([{ field: "liked", value: true }]), definition: parseSmartDefinition(raw) };
    const store = { items: { [item.id]: item }, deleted: {}, prunedBefore: 0 };
    expect(parseSmartVault(mergeSmartPlaylists(emptySmartPlaylists(), parseSmartVault(store)))).toEqual(store);
  });
  it("selects nothing for an unknown mode, never matches an unknown source, falls back to the default sort and caps the limit", () => {
    expect(ids([{ field: "liked", value: true }], { mode: "most" as never })).toEqual([]);
    expect(ids([{ field: "source", value: "local-file" }])).toEqual([]);
    expect(ids([{ field: "source", value: "local-file" }, { field: "liked", value: true }], { mode: "or" })).toEqual([library[0].track.id]);
    const all: SmartRule[] = [{ field: "playsMin", value: 0 }];
    expect(ids(all, { sort: "energy-desc" as never })).toEqual(ids(all, { sort: "added-desc" }));
    const many = Array.from({ length: 501 }, (_, index) => ({ ...library[0], track: { ...song(index + 100) } }));
    expect(resolveSmartPlaylist(playlist(all, { limit: 2000 }), many, now)).toHaveLength(500);
  });
  it("never matches an unknown rule", () => {
    expect(ids([future])).toEqual([]);
    expect(ids([future, { field: "liked", value: true }])).toEqual([]);
    expect(ids([future, { field: "liked", value: true }], { mode: "or" })).toEqual([library[0].track.id]);
    expect(ids([{ field: "laterText", value: "rock" } as unknown as SmartRule])).toEqual([]);
  });
});
