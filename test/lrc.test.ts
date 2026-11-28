import { expect, it } from "vitest";
import { MAX_LYRIC_CHARACTERS, MAX_LYRIC_LINES, parseLrc, validLrc } from "../src/shared/lrc";

const tags = Array.from({ length: 16 }, (_, index) => `[00:${String(index).padStart(2, "0")}]`).join("");

it("accepts 16 timestamp tags and drops synchronization above that limit", () => {
  expect(parseLrc(`${tags}Dummy`)).toHaveLength(16);
  expect(parseLrc(`${tags}[00:16]Dummy`)).toEqual([]);
  expect(parseLrc(`${"[00:01]".repeat(5_000)}${"x".repeat(30_000)}`)).toEqual([]);
});

it("deduplicates equivalent times within a line and preserves distinct source lines", () => {
  expect(parseLrc("[00:01][0:01.0][00:01.000]First\n[00:01]Second"))
    .toEqual([{ time: 1, text: "First" }, { time: 1, text: "Second" }]);
  expect(parseLrc("[offset:-2000]\n[00:00][00:01]Dummy"))
    .toEqual([{ time: 0, text: "Dummy" }]);
});

it("accepts 2,000 expanded lines and drops synchronization on the next line", () => {
  const lyrics = Array.from({ length: 125 }, () => `${tags}Dummy`).join("\n");
  expect(parseLrc(lyrics)).toHaveLength(MAX_LYRIC_LINES);
  expect(parseLrc(`${lyrics}\n[00:17]Extra`)).toEqual([]);
});

it("accepts 200,000 expanded characters and drops synchronization above that limit", () => {
  const text = "x".repeat(MAX_LYRIC_CHARACTERS / 16);
  const lines = parseLrc(`${tags}${text}`);
  expect(lines).toHaveLength(16);
  expect(lines.reduce((total, line) => total + line.text.length, 0)).toBe(MAX_LYRIC_CHARACTERS);
  expect(parseLrc(`${tags}${text}x`)).toEqual([]);
  expect(parseLrc(`${tags}${text}\n[00:17]`)).toEqual([]);
});

it("keeps format validation separate so over-limit synchronization can use plain lyrics", () => {
  expect(validLrc(`${tags}[00:16]Dummy`)).toBe(true);
  expect(validLrc("[00:99]Malformed")).toBe(false);
});
