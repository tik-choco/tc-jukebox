import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { overlayThemeCss } from "../src/shared/overlay-theme-css.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

describe("overlayThemeCss", () => {
  const css = overlayThemeCss(read("../src/shared/ui.css"));

  it("moves every theme and appearance selector off the page-visible host", () => {
    expect(css).not.toMatch(/:host\b/);
    expect(css).not.toMatch(/:root\s*,/);
    expect(css).toContain('.theme-root[data-theme="neon"][data-appearance="dark"] {');
    expect(css).toContain('.theme-root:not([data-appearance="light"]) {');
    expect(css).toContain('.theme-root[data-theme="neon"]:not([data-appearance="light"]) {');
  });

  it("keeps the base token block on the theme element", () => {
    expect(css).toMatch(/\.theme-root \{\s*color-scheme: light;/);
  });

  it("keeps theme attributes and generated colors off the host element in the overlay", () => {
    const overlay = read("../src/content/overlay.ts");
    expect(overlay).toContain("installTheme(themeRoot, false)");
    expect(overlay).not.toMatch(/installTheme\(host\b/);
  });
});
