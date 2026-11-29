import { describe, expect, it } from "vitest";
import { TAG_VOCABULARY } from "../src/core/tag-vocabulary-data";
import { lookupTagPosition, resolveTag, TAG_CANONICAL_NAMES } from "../src/core/tag-vocabulary";

describe("protocol 4 vocabulary", () => {
  it.each([
    ["children's music", [0.3, 0.6, 0.2]],
    ["holiday", [0.3, 0.6, 0.2]],
    ["orchestra", [0, 0.1, -0.85]],
    ["flamenco", [0.05, 0.3, -0.65]],
    ["afrobeat", [0.05, 0.3, -0.65]],
  ] as const)("removes the %s parent while preserving its protocol 3 lookup coordinate", (name, position) => {
    expect(TAG_VOCABULARY.find(entry => entry.name === name)?.parent).toBeUndefined();
    expect(lookupTagPosition(name)).toEqual(position);
    expect(resolveTag(name).matched).toEqual([{ name, weight: 1 }]);
  });

  it.each([
    ["experimental", "electronic", [0.45, 0.2, 0.9]],
    ["christian", "world", [0.05, 0.3, -0.65]],
    ["religious", "world", [0.05, 0.3, -0.65]],
  ] as const)("restores the former %s coordinate from %s without restoring its parent", (name, formerParent, position) => {
    expect(TAG_VOCABULARY.find(entry => entry.name === name)?.parent).toBeUndefined();
    expect(lookupTagPosition(name)).toEqual(position);
    expect(lookupTagPosition(name)).toEqual(lookupTagPosition(formerParent));
    expect(resolveTag(name).matched).toEqual([{ name, weight: 1 }]);
  });

  it.each([
    ["idol", "pop"], ["kayokyoku", "pop"], ["gospel", "soul"], ["visual kei", "rock"],
    ["ska", "reggae"], ["drone", "ambient"], ["new age", "ambient"], ["minimalism", "classical"],
  ])("retains the reviewed %s parent %s", (name, parent) => {
    expect(TAG_VOCABULARY.find(entry => entry.name === name)?.parent).toBe(parent);
  });

  it.each([
    ["doom metal", "metal", [0.25, -0.8, -0.2]],
    ["soft rock", "rock", [0.1, 0.25, -0.4]],
    ["chillstep", "dubstep", [-0.25, 0.2, 0.85]],
    ["dungeon synth", "ambient", [-0.65, -0.55, 0.65]],
    ["trot", "pop", [0.35, 0.45, -0.15]],
    ["acid jazz", "jazz", [0.35, 0.45, -0.25]],
    ["jazz fusion", "jazz", [0.4, 0.2, -0.35]],
    ["reggaeton", "latin", [0.7, 0.55, 0.55]],
  ] as const)("gives %s its own coordinate and retains parent %s", (name, parent, position) => {
    const entry = TAG_VOCABULARY.find(entry => entry.name === name);
    expect(entry?.parent).toBe(parent);
    expect(entry?.position).toEqual(position);
    expect(lookupTagPosition(name)).toEqual(position);
    expect(lookupTagPosition(name)).not.toEqual(lookupTagPosition(parent));
  });

  it("keeps standalone hardcore parentless at its existing coordinate", () => {
    expect(resolveTag("hardcore").matched).toEqual([{ name: "hardcore", weight: 1 }]);
    expect(lookupTagPosition("hardcore")).toEqual([0.95, 0.1, 0.9]);
  });

  it.each([
    ["hardcore techno", "electronic"], ["happy hardcore", "hardcore techno"],
    ["gabber", "hardcore techno"], ["j-core", "hardcore techno"], ["hardcore punk", "punk"],
  ])("resolves exact and partial %s with only its direct parent %s", (name, parent) => {
    expect(resolveTag(name).matched).toEqual([{ name, weight: 1 }, { name: parent, weight: 0.5 }]);
    expect(resolveTag(`modern ${name}`).matched).toEqual([{ name, weight: 0.7 }, { name: parent, weight: 0.5 }]);
    expect(lookupTagPosition(name)).toEqual(lookupTagPosition(parent === "electronic" ? "hardcore" : parent));
  });

  it.each(["edm trap", "trap edm"])("resolves %s as electronic without a hip hop component", (alias) => {
    expect(resolveTag(alias).canonical).toBe("edm trap");
    expect(resolveTag(alias).matched).toEqual([{ name: "edm trap", weight: 1 }, { name: "electronic", weight: 0.5 }]);
    expect(resolveTag(`modern ${alias}`).matched).toEqual([{ name: "edm trap", weight: 0.7 }, { name: "electronic", weight: 0.5 }]);
    expect(lookupTagPosition(alias)).toEqual(lookupTagPosition("electronic"));
    expect(TAG_VOCABULARY.find(entry => entry.name === "edm trap")?.position).toBeUndefined();
    expect(resolveTag("trap").matched).toEqual([{ name: "trap", weight: 1 }, { name: "hip hop", weight: 0.5 }]);
  });

  it("keeps canonical vocabulary within 500 entries", () => {
    expect(TAG_CANONICAL_NAMES.length).toBeLessThanOrEqual(500);
  });
});
