import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../src/core/types";
import type { SmartDefinition, SmartPlaylist, SmartRule } from "../src/shared/smart-playlists";
import { resolveSmartPlaylist } from "../src/shared/smart-playlists";
import { parseSmartDefinition, parseSmartPlaylist, parseSmartPlaylists } from "../src/shared/smart-playlist-validation";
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
    { mode: "unknown" }, { sort: ["random"] }, { sort: "unknown" }, { limit: 0 }, { limit: 501 }, { rules: [] },
    { rules: new Array(21).fill({ field: "liked", value: true }) },
    { rules: [{ field: "liked", value: "true" }] }, { rules: [{ field: "source", value: ["ai"] }] },
    { rules: [{ field: "source", value: "unknown" }] }, { rules: [{ field: "tag", value: "" }] },
    { rules: [{ field: "tag", value: "a".repeat(201) }] }, { rules: [{ field: "playsMin", value: -1 }] },
    { rules: [{ field: "playsMin", value: Infinity }] }, { rules: [{ field: "playsMax", value: 1.5 }] },
    { rules: [{ field: "playsMax", value: 1_000_000_001 }] }, { rules: [{ field: "addedWithinDays", value: 36501 }] },
    { rules: [{ field: "other", value: true }] }, { visibility: "friends" },
  ])("rejects malformed definition %j", patch => {
    expect(() => parseSmartDefinition({ ...definition([{ field: "liked", value: true }]), ...patch })).toThrow();
  });
  it("requires private visibility and matching IDs", () => {
    const item = playlist([{ field: "liked", value: true }]);
    expect(() => parseSmartPlaylist({ ...item, visibility: "friends" })).toThrow();
    expect(() => parseSmartPlaylists({ items: { other: item }, deleted: {}, prunedBefore: 0 })).toThrow();
    expect(parseSmartPlaylist(item)).toEqual(item);
  });
});
