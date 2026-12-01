import { describe, expect, it } from "vitest";
import { TAG_VOCABULARY } from "../src/core/tag-vocabulary-data";
import { lookupTagPosition, resolveTag } from "../src/core/tag-vocabulary";

describe("protocol 5 vocabulary", () => {
  it.each([
    ["gospel", "soul", [0.1, 0.45, -0.4]],
    ["new age", "ambient", [-0.9, 0, 0.55]],
  ] as const)("removes the %s parent while preserving its former %s coordinate", (name, formerParent, position) => {
    const entry = TAG_VOCABULARY.find(entry => entry.name === name);
    expect(entry?.parent).toBeUndefined();
    expect(entry?.position).toEqual(position);
    expect(lookupTagPosition(name)).toEqual(position);
    expect(lookupTagPosition(name)).toEqual(lookupTagPosition(formerParent));
    expect(resolveTag(name).matched).toEqual([{ name, weight: 1 }]);
  });

  it("removes the ska parent and gives it a higher energy coordinate than reggae", () => {
    const entry = TAG_VOCABULARY.find(entry => entry.name === "ska");
    expect(entry?.parent).toBeUndefined();
    expect(entry?.position).toEqual([0.6, 0.65, -0.4]);
    expect(lookupTagPosition("ska")).toEqual([0.6, 0.65, -0.4]);
    expect(lookupTagPosition("ska")![0]).toBeGreaterThan(lookupTagPosition("reggae")![0]);
    expect(resolveTag("ska").matched).toEqual([{ name: "ska", weight: 1 }]);
  });

  it("keeps ska punk under punk and has no children inheriting the detached tags", () => {
    expect(TAG_VOCABULARY.find(entry => entry.name === "ska punk")?.parent).toBe("punk");
    expect(TAG_VOCABULARY.filter(entry => entry.parent !== undefined && ["gospel", "new age", "ska"].includes(entry.parent)))
      .toEqual([]);
  });
});
