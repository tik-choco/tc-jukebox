import { describe, expect, it } from "vitest";
import { FEATURE_DIM, FEATURE_WEIGHTS, PROJECTION_SEED, PROTOCOL_VERSION } from "../src/core/constants";
import { TAG_VOCABULARY, type TagVocabularyEntry } from "../src/core/tag-vocabulary-data";
import { canonicalTagNames, createTagVocabulary, lookupTagPosition, resolveTag, TAG_CANONICAL_NAMES } from "../src/core/tag-vocabulary";
import { fnv1a, project3, trackPosition, trackVector } from "../src/core/features";
import { lookupGenre } from "../src/core/lexicon";
import { LEGACY_GENRE_POSITIONS } from "./fixtures/legacy-genre-positions";

// Version 3 was captured by applying this fingerprint calculation to the behavior of commit 3bb6987 (the last
// protocol-3 code). Later rows come from the failing assertion message after the change that bumps the version.
const protocolFingerprints: Readonly<Partial<Record<number, string>>> = {
  3: "e6753ebc",
  4: "be9bf982",
  5: "089c2689",
};

const fingerprintTags = [
  "nu-disco", "nu disco", "Nu_Disco", "#nu disco", "future-funk", "future funk",
  "hip-hop/rap", "r&b／unknown-style", "singer/songwriter", "fresh hip-hop recording",
  "japanese city pop", "unknown-style", "シティポップ", "おすすめ シティポップ", "ハウス",
  "modern hardcore techno", "modern happy hardcore", "hardcore punk", "trap edm",
];

const sample: readonly TagVocabularyEntry[] = [
  { name: "electronic", aliases: [], position: [0.4, 0.2, 0.9] },
  { name: "house", aliases: ["ハウス"], parent: "electronic" },
  { name: "deep house", aliases: ["ディープハウス"], parent: "house" },
  { name: "pop", aliases: ["ポップ"], position: [0.3, 0.6, 0.2] },
  { name: "city pop", aliases: ["シティポップ"], parent: "pop" },
  { name: "r&b", aliases: ["rnb"] },
  { name: "drum and bass", aliases: ["dnb"] },
];

describe("tag vocabulary", () => {
  it("keeps the former 94 coordinate entries, including merged aliases", () => {
    expect(Object.keys(LEGACY_GENRE_POSITIONS)).toHaveLength(94);
    for (const [tag, position] of Object.entries(LEGACY_GENRE_POSITIONS)) {
      expect(lookupTagPosition(tag), tag).toEqual(position);
      expect(resolveTag(tag).canonical, tag).toBeDefined();
    }
  });

  it("has a bounded canonical vocabulary and valid parents and aliases", () => {
    expect(TAG_CANONICAL_NAMES.length).toBeLessThanOrEqual(500);
    expect(new Set(TAG_CANONICAL_NAMES).size).toBe(TAG_VOCABULARY.length);
    expect(() => createTagVocabulary(TAG_VOCABULARY)).not.toThrow();
  });

  // Regression check over fixed inputs: it catches resolution changes visible in the canonical names and
  // fingerprintTags, not changes that only affect other inputs. Add a probe tag when adding a resolution branch.
  it("requires a new protocol version for changes to vectors or positions", () => {
    // Preserve declaration order and encode the same four fields for every entry.
    const entries = TAG_VOCABULARY.map(({ name, aliases, parent, position }) =>
      [name, aliases, parent ?? null, position ?? null]);
    const round = (values: readonly number[]) => values.map(value => Number(value.toFixed(8)));
    const tracks = [
      ...[...TAG_CANONICAL_NAMES, ...fingerprintTags].map(tag => ({ tags: [tag], artist: "" })),
      { tags: ["nu-disco", "nu disco", "hip-hop/rap", "jazz"], artist: "Synthetic Artist" },
      { tags: [], artist: "Synthetic Artist" },
    ];
    const features = tracks.map(track => [track, round(trackVector(track)), round(trackPosition(track))]);
    const fingerprint = fnv1a(JSON.stringify({
      entries, featureDim: FEATURE_DIM, weights: FEATURE_WEIGHTS, projectionSeed: PROJECTION_SEED, features,
    })).toString(16).padStart(8, "0");
    expect(fingerprint, "ベクトル・座標が変わる変更です。PROTOCOL_VERSION を上げて対応表に新しい版の指紋を足してください")
      .toBe(protocolFingerprints[PROTOCOL_VERSION]);
  });

  it("normalizes tag punctuation locally while preserving meaningful conjunctions", () => {
    const vocabulary = createTagVocabulary(sample);
    for (const tag of ["#ＤＥＥＰ－ＨＯＵＳＥ", "deep_house"]) {
      expect(vocabulary.resolve(tag).canonical).toBe("deep house");
    }
    for (const tag of ["r & b", "r and b", "r n b", "rnb"]) {
      expect(vocabulary.resolve(tag).canonical).toBe("r&b");
    }
    for (const tag of ["drum & bass", "drum n bass", "drum-and-bass"]) {
      expect(vocabulary.resolve(tag).canonical).toBe("drum and bass");
    }
  });

  it("adds only the direct parent and inherits the first available coordinate", () => {
    const vocabulary = createTagVocabulary(sample);
    expect(vocabulary.resolve("deep house")).toEqual({
      key: "deep house", canonical: "deep house", direct: ["deep house"],
      matched: [{ name: "deep house", weight: 1 }, { name: "house", weight: 0.5 }],
    });
    expect(vocabulary.lookupPosition("deep house")).toEqual([0.4, 0.2, 0.9]);
  });

  it.each(["hardcore punk", "post-hardcore", "melodic hardcore"])("gives %s the punk parent without matching electronic hardcore", (tag) => {
    expect(resolveTag(tag).matched).toEqual([{ name: tag, weight: 1 }, { name: "punk", weight: 0.5 }]);
    expect(resolveTag(`modern ${tag}`).matched).toEqual([{ name: tag, weight: 0.7 }, { name: "punk", weight: 0.5 }]);
    expect(lookupTagPosition(tag)).toEqual(lookupTagPosition("punk"));
  });

  it.each([
    ["nu-disco", "nu disco"], ["Nu_Disco", "#nu disco"], ["future-funk", "future funk"],
    ["future-funk/nu-disco", "future funk/nu disco"],
    ["fresh hip-hop recording", "fresh hip hop recording"],
  ])("hashes %s and %s using the same unresolved vocabulary keys", (variant, plain) => {
    for (const tag of [variant, plain]) expect(resolveTag(tag).canonical, tag).toBeUndefined();
    const first = { tags: [variant], artist: "" };
    const second = { tags: [plain], artist: "" };
    expect(trackVector(first)).toEqual(trackVector(second));
    expect(trackPosition(first)).toEqual(trackPosition(second));
  });

  it("counts an unresolved key once per track even when spelling variants coexist", () => {
    const merged = { tags: ["nu-disco", "nu disco", "Nu_Disco", "pop"], artist: "" };
    const single = { tags: ["nu disco", "pop"], artist: "" };
    expect(trackVector(merged)).toEqual(trackVector(single));
    expect(trackPosition(merged)).toEqual(trackPosition(single));
  });

  it("keeps partial matches as features alongside the unresolved key", () => {
    const tag = "fresh hip-hop recording";
    expect(resolveTag(tag).matched).toEqual([{ name: "hip hop", weight: 0.7 }]);
    const buckets = ["fresh hip hop recording", "hip hop"].map(name => fnv1a(`tag:${name}`) % FEATURE_DIM);
    const vector = trackVector({ tags: [tag], artist: "" });
    const length = Math.hypot(1, 0.7);
    expect(buckets[0]).not.toBe(buckets[1]);
    expect(Math.abs(vector[buckets[0]])).toBeCloseTo(1 / length, 8);
    expect(Math.abs(vector[buckets[1]])).toBeCloseTo(0.7 / length, 8);
  });

  it("resolves longest nonoverlapping Latin phrases and only whole Japanese aliases", () => {
    const vocabulary = createTagVocabulary(sample);
    const result = vocabulary.resolve("japanese city pop deep-house");
    expect(result.canonical).toBeUndefined();
    expect(result.direct).toEqual(["deep house", "city pop"]);
    expect(result.matched).toEqual([
      { name: "city pop", weight: 0.7 }, { name: "pop", weight: 0.5 },
      { name: "deep house", weight: 0.7 }, { name: "house", weight: 0.5 },
    ]);
    const japanese = vocabulary.resolve("懐かしいシティポップ特集");
    expect(japanese.direct).toEqual([]);
    expect(japanese.matched).toEqual([]);
    expect(vocabulary.resolve("シティポップ").canonical).toBe("city pop");
    expect(vocabulary.resolve("おすすめ シティポップ").matched).toEqual([]);
    expect(resolveTag("ブロック").matched).toEqual([]);
    expect(resolveTag("ロック").canonical).toBe("rock");
    expect(vocabulary.resolve("pophousehold").matched).toEqual([]);
  });

  it("resolves independent slash-separated genres without losing either", () => {
    const result = createTagVocabulary(sample).resolve("house/r&b");
    expect(result.direct).toEqual(["house", "r&b"]);
    expect(result.matched).toContainEqual({ name: "house", weight: 1 });
    expect(result.matched).toContainEqual({ name: "r&b", weight: 1 });
  });

  it.each([
    ["hip-hop/rap", ["hip hop", "rap"]],
    ["r&b/soul", ["r&b", "soul"]],
  ])("gives %s both component features and their mean genre coordinate", (tag, names) => {
    const resolved = resolveTag(tag);
    expect(resolved.direct).toEqual(names);
    for (const name of names) expect(resolved.matched).toContainEqual({ name, weight: 1 });
    const compound = { tags: [tag], artist: "" };
    expect(trackVector(compound)).toEqual(trackVector({ tags: names, artist: "" }));
    expect(trackPosition(compound)).toEqual(trackPosition({ tags: names, artist: "" }));
    const mean = [0, 1, 2].map((axis) => names.reduce((sum, name) => sum + lookupTagPosition(name)![axis], 0) / names.length);
    expect(lookupGenre(tag)).toEqual(mean);
    const projection = project3(trackVector(compound));
    expect(trackPosition(compound)).toEqual(mean.map((value, axis) => value * 0.85 + projection[axis] * 0.15));
  });

  it("keeps a whole slash alias intact before considering components", () => {
    expect(resolveTag("singer/songwriter").canonical).toBe("singer-songwriter");
    expect(resolveTag("singer/songwriter").parts).toBeUndefined();
    expect(trackVector({ tags: ["singer/songwriter"], artist: "" })).toEqual(trackVector({ tags: ["singer-songwriter"], artist: "" }));
    expect(lookupGenre("singer/songwriter")).toEqual(lookupGenre("singer-songwriter"));
    const vocabulary = createTagVocabulary([
      { name: "whole", aliases: ["first/second"] },
      { name: "first", aliases: [] }, { name: "second", aliases: [] },
    ]);
    expect(vocabulary.resolve("first / second").direct).toEqual(["whole"]);
    expect(vocabulary.resolve("first second").canonical).toBeUndefined();
  });

  it("only splits real slash delimiters and skips empty components", () => {
    expect(resolveTag("℅").parts).toBeUndefined();
    expect(canonicalTagNames("℅")).toEqual(["℅"]);
    expect(canonicalTagNames("hip-hop／ /rap/")).toEqual(["hip hop", "rap"]);
  });

  it("counts exact canonical components while preserving unknown or partial labels", () => {
    expect(canonicalTagNames("lofi")).toEqual(["lo-fi"]);
    expect(canonicalTagNames("singer/songwriter")).toEqual(["singer-songwriter"]);
    expect(canonicalTagNames("hip-hop/rap")).toEqual(["hip hop", "rap"]);
    expect(canonicalTagNames("r&b/unknown-style")).toEqual(["r&b", "unknown-style"]);
    expect(canonicalTagNames("r&b／ＵＮＫＮＯＷＮ")).toEqual(["r&b", "ＵＮＫＮＯＷＮ"]);
    expect(canonicalTagNames("unknown/style")).toEqual(["unknown/style"]);
    expect(canonicalTagNames("japanese city pop")).toEqual(["japanese city pop"]);
    expect(lookupGenre("hip-hop/unknown-style")).toEqual(lookupGenre("hip hop"));
  });

  it("detects unknown parents, cycles, canonical and cross-entry alias collisions", () => {
    const build = (entries: readonly TagVocabularyEntry[]) => () => createTagVocabulary(entries);
    expect(build([{ name: "a", aliases: [], parent: "missing" }])).toThrow("Unknown tag parent");
    expect(build([
      { name: "a", aliases: [], parent: "b", position: [0, 0, 0] },
      { name: "b", aliases: [], parent: "a" },
    ])).toThrow("Cyclic tag parent");
    expect(build([{ name: "a", aliases: [] }, { name: "a", aliases: [] }])).toThrow("Duplicate canonical");
    expect(build([{ name: "r&b", aliases: [] }, { name: "other", aliases: ["r n b"] }])).toThrow("Duplicate tag alias");
    expect(build([{ name: "a", aliases: ["a", "#Ａ"] }])).not.toThrow();
    expect(build(Array.from({ length: 501 }, (_, i) => ({ name: `tag${i}`, aliases: [] })))).toThrow("exceeds 500");
  });

  it("memoizes hits and misses, freezes results, and evicts oldest entries", () => {
    const vocabulary = createTagVocabulary(sample, 2);
    const known = vocabulary.resolve("house");
    const unknown = vocabulary.resolve("unknown");
    const before = vocabulary.diagnostics;
    expect(vocabulary.resolve("house")).toBe(known);
    expect(vocabulary.resolve("unknown")).toBe(unknown);
    expect(vocabulary.diagnostics).toEqual(before);
    expect(Object.isFrozen(known.matched)).toBe(true);
    vocabulary.resolve("another");
    expect(vocabulary.diagnostics.memoSize).toBe(2);
    expect(vocabulary.resolve("house")).not.toBe(known);
  });

  it("keeps lookup work independent of vocabulary size for a fixed tag", () => {
    const large = [...sample, ...Array.from({ length: 400 }, (_, i) => ({
      name: `genre${i}`, aliases: [`別名${i}`],
    }))];
    const smallVocabulary = createTagVocabulary(sample);
    const largeVocabulary = createTagVocabulary(large);
    for (const vocabulary of [smallVocabulary, largeVocabulary]) vocabulary.resolve("fresh deep house recording");
    expect(largeVocabulary.diagnostics.indexLookups).toBe(smallVocabulary.diagnostics.indexLookups);
  });
});
