import { describe, expect, it } from "vitest";
import en from "../public/_locales/en/messages.json";
import ja from "../public/_locales/ja/messages.json";
import zhCN from "../public/_locales/zh_CN/messages.json";
import { knownTrackPosition, trackPosition } from "../src/core/features";
import { TAG_VOCABULARY } from "../src/core/tag-vocabulary-data";
import type { LibraryEntry } from "../src/core/types";
import { MOOD_PRESETS, MOOD_PRESET_FEW_TRACKS, libraryPositions, moodPreset, moodPresetAvailability, moodPresetsAvailability } from "../src/shared/mood-presets";
import type { MoodPresetId } from "../src/shared/mood-presets";
import { smartMatches } from "../src/shared/smart-playlists";
import { parseSmartDefinition } from "../src/shared/smart-playlist-validation";
import { song } from "./playlist-fixtures";

const now = 100 * 86_400_000;
const entry = (number: number, tags: string[], patch: Partial<LibraryEntry> = {}): LibraryEntry =>
  ({ track: { ...song(number), tags }, liked: false, disliked: false, plays: 0, skips: 0, addedAt: now, shared: false, ...patch });
const presetsFor = (tags: string[]): MoodPresetId[] =>
  MOOD_PRESETS.filter(preset => smartMatches(preset.definition, [entry(1, tags)], now).length).map(preset => preset.id);

describe("knownTrackPosition", () => {
  it("averages dictionary positions only and ignores the artist", () => {
    expect(knownTrackPosition({ tags: ["metal"] })).toEqual([0.95, -0.45, -0.2]);
    // The alias and its canonical name count once.
    const mixed = knownTrackPosition({ tags: ["ambient", "メタル", "metal"] })!;
    [0.025, -0.225, 0.175].forEach((value, axis) => expect(mixed[axis]).toBeCloseTo(value, 10));
    expect(knownTrackPosition({ tags: ["metal"], artist: "Dummy A" } as never)).toEqual(knownTrackPosition({ tags: ["metal"] }));
  });
  it("returns undefined without a dictionary position while trackPosition still projects", () => {
    for (const tags of [[], ["dummy-unknown-tag"]]) {
      expect(knownTrackPosition({ tags })).toBeUndefined();
      expect(trackPosition({ tags, artist: "Dummy" })).toHaveLength(3);
    }
  });
});

describe("mood presets", () => {
  it("keeps six stable presets built from axis ranges only", () => {
    expect(MOOD_PRESETS.map(preset => preset.id)).toEqual(["focus", "workout", "chill", "upbeat", "mellow", "acoustic"]);
    const messages: Record<string, { message: string } | undefined>[] = [ja, en, zhCN];
    for (const preset of MOOD_PRESETS) {
      expect(moodPreset(preset.id)).toBe(preset);
      expect(parseSmartDefinition(structuredClone(preset.definition))).toEqual(preset.definition);
      expect(preset.definition).toMatchObject({ mode: "and", sort: "random", limit: 50 });
      expect(preset.definition.rules).toContainEqual({ field: "excludeDisliked", value: true });
      expect(preset.definition.rules.some(rule => rule.field === "tag" || rule.field === "tagNot")).toBe(false);
      for (const catalog of messages) expect(catalog[preset.nameKey]?.message, preset.nameKey).toBeTruthy();
    }
  });
  // Calibration: representative dictionary tags fall into the intuitive presets.
  // Revisit this table when coordinates in src/core/tag-vocabulary-data.ts change. Pairs that sit exactly on a threshold
  // (ballad / chill's mood floor, happy / workout's energy floor) are deliberately not asserted.
  it.each([
    [["rock"], ["workout"], ["focus", "chill", "mellow"]],
    [["metal"], ["workout"], ["focus", "chill", "upbeat", "acoustic"]],
    [["edm"], ["workout", "upbeat"], ["focus", "chill", "mellow", "acoustic"]],
    [["techno"], ["workout"], ["chill", "acoustic"]],
    [["hip hop"], ["workout"], ["chill", "acoustic"]],
    [["ambient"], ["chill"], ["workout", "upbeat", "acoustic"]],
    [["sleep"], ["chill"], ["workout"]],
    [["lo-fi"], ["focus", "chill"], ["workout", "acoustic"]],
    [["study"], ["focus", "chill"], ["workout"]],
    [["classical"], ["focus", "chill", "acoustic"], ["workout", "upbeat"]],
    [["piano"], ["focus", "chill", "acoustic"], ["workout"]],
    [["acoustic"], ["acoustic"], ["workout"]],
    [["folk"], ["acoustic", "chill"], ["workout"]],
    [["jazz"], ["focus", "acoustic"], ["workout"]],
    [["pop"], ["upbeat"], ["chill", "mellow", "acoustic"]],
    [["j-pop"], ["upbeat"], ["chill", "mellow"]],
    [["happy"], ["upbeat"], ["mellow"]],
    [["disco"], ["upbeat", "workout"], ["mellow", "chill"]],
    [["sad"], ["mellow"], ["upbeat", "workout"]],
    [["ballad"], ["mellow"], ["upbeat", "workout"]],
    [["enka"], ["mellow", "acoustic"], ["upbeat"]],
    [["sad", "j-pop"], ["mellow"], ["upbeat"]],
    [["melancholy", "indie rock"], ["mellow"], ["upbeat", "workout"]],
    [["lo-fi", "chillhop", "study"], ["focus", "chill"], ["workout"]],
    [["acoustic", "folk", "singer-songwriter"], ["acoustic", "chill"], ["workout"]],
  ] as [string[], MoodPresetId[], MoodPresetId[]][])("places %j in %j and not in %j", (tags, included, excluded) => {
    const presets = presetsFor(tags);
    for (const id of included) expect(presets).toContain(id);
    for (const id of excluded) expect(presets).not.toContain(id);
  });
  it("matches a reasonable share of the dictionary for every preset", () => {
    const library = TAG_VOCABULARY.map((item, index) => entry(index, [item.name])).filter(item => knownTrackPosition(item.track));
    for (const preset of MOOD_PRESETS) {
      const count = smartMatches(preset.definition, library, now).length;
      // Mellow is the narrowest: few dictionary genres are both calm and dark.
      expect(count, preset.id).toBeGreaterThanOrEqual(10);
      expect(count, preset.id).toBeLessThan(library.length * 0.6);
    }
  });
});

describe("moodPresetAvailability", () => {
  const workout = moodPreset("workout");
  it("explains an empty result", () => {
    expect(moodPresetAvailability(workout, [], now)).toEqual({ count: 0, few: true, empty: "no-known-position" });
    expect(moodPresetAvailability(workout, [entry(1, ["dummy-unknown-tag"]), entry(2, [])], now))
      .toEqual({ count: 0, few: true, empty: "no-known-position" });
    expect(moodPresetAvailability(workout, [entry(1, ["ambient"]), entry(2, ["metal"], { disliked: true })], now))
      .toEqual({ count: 0, few: true, empty: "no-match" });
  });
  it("counts every match before the track limit and flags small results", () => {
    const many = Array.from({ length: 60 }, (_, index) => entry(index + 1, ["metal"]));
    expect(moodPresetAvailability(workout, many, now)).toEqual({ count: 60, few: false });
    expect(moodPresetAvailability(workout, many.slice(0, MOOD_PRESET_FEW_TRACKS), now)).toEqual({ count: MOOD_PRESET_FEW_TRACKS, few: false });
    expect(moodPresetAvailability(workout, many.slice(0, MOOD_PRESET_FEW_TRACKS - 1), now)).toEqual({ count: MOOD_PRESET_FEW_TRACKS - 1, few: true });
  });
  it("shares one position per track across every preset", () => {
    const library = [entry(1, ["metal"]), entry(2, ["ambient"]), entry(3, ["dummy-unknown-tag"]), entry(4, ["acoustic"])];
    const all = moodPresetsAvailability(library, now);
    expect(Object.keys(all)).toEqual(MOOD_PRESETS.map(preset => preset.id));
    for (const preset of MOOD_PRESETS) expect(all[preset.id]).toEqual(moodPresetAvailability(preset, library, now));
    // The supplied positions are used instead of recomputing them.
    const positions = new Map(libraryPositions(library)).set(library[2], [0.9, 0, 0]);
    expect(moodPresetAvailability(workout, library, now, positions).count).toBe(2);
    expect(moodPresetAvailability(workout, library, now).count).toBe(1);
  });
});
