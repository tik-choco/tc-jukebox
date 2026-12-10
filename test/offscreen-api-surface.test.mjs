import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Offscreen documents expose only chrome.runtime. Any other extension API is undefined there
// and fails at runtime with a TypeError, even though unit tests that stub `chrome` pass.
// Type-only references such as `chrome.storage.StorageChange` are fine.
const ALLOWED = new Set([
  // Default used only when deps.hasHostPermission is not given; the offscreen RPC always passes it.
  "ai-composition.ts:chrome.permissions",
]);

it("offscreen code calls no extension API other than chrome.runtime", () => {
  const dir = new URL("../src/offscreen/", import.meta.url);
  const found = [];
  for (const file of readdirSync(dir).filter(name => name.endsWith(".ts"))) {
    const source = readFileSync(new URL(file, dir), "utf8");
    for (const match of source.matchAll(/\bchrome\.(?!runtime\b)([a-z]\w*)\.(?![A-Z])/g)) {
      const key = `${file}:chrome.${match[1]}`;
      if (!ALLOWED.has(key)) found.push(key);
    }
  }
  expect(found).toEqual([]);
});

it("offscreen code does not invoke runtime i18n message helpers", () => {
  const dir = new URL("../src/offscreen/", import.meta.url);
  const found = [];
  for (const file of readdirSync(dir).filter(name => name.endsWith(".ts"))) {
    const source = readFileSync(new URL(file, dir), "utf8");
    if (/\b(?:localizedMessage|localizedLanguage|localizedError)\b/.test(source)) found.push(file);
  }
  expect(found).toEqual([]);
});
