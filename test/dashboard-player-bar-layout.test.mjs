import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps a compact row at 640px, full controls above it, and space after the content", () => {
  const css = readFileSync(new URL("../src/dashboard/style.css", import.meta.url), "utf8");
  expect(css).toContain("padding-block-end: calc(var(--player-bar-clearance) + 1.5rem)");
  expect(css).toContain("--player-bar-height, 12rem");
  expect(css).toContain("--player-bar-height, 5rem");
  expect(css).toContain("inset-block-end: var(--player-bar-clearance)");
  expect(css).toContain("calc(var(--player-bar-clearance, max(1rem, env(safe-area-inset-bottom))) + max(3rem, var(--target-size) + .75rem) + .5rem)");
  expect(css).toMatch(/@media \(max-width: 640px\) \{\s+\.dashboard-player-bar[^}]+flex-wrap: nowrap/);
  const compact = ".player-bar-skip, .player-bar-artist, .player-bar-volume, .player-bar-destination { display: none; }";
  expect(css).toContain(compact);
  expect(css).not.toMatch(/@media \(max-width: (?:960|1200)px\)[^\n]*display: none/);
});
