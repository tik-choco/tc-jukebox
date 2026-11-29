// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it } from "vitest";
import { BrandLogo, createBrandLogo } from "../src/shared/brand";
import { brandPaths, themeBrandPaths } from "../src/shared/brand-paths";

afterEach(() => { delete document.documentElement.dataset.theme; });

it("preserves the Mr Dafoe outlines for Standard, Neon, Miami Neon and custom themes", () => {
  for (const theme of ["standard", "neon", "miami-neon-86", "custom", "unknown"]) {
    const target = document.createElement("div");
    target.dataset.theme = theme;
    for (const variant of ["wordmark", "mark"] as const) {
      const logo = createBrandLogo(variant, target);
      expect(logo.getAttribute("viewBox")).toBe(brandPaths[variant].viewBox);
      expect(logo.querySelector("path")?.getAttribute("d")).toBe(brandPaths[variant].path);
    }
  }
});

it("switches every themed wordmark and mark live inside a closed shadow root", () => {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const target = document.createElement("div");
  shadow.append(target);
  const wordmark = createBrandLogo("wordmark", target);
  const mark = createBrandLogo("mark", target);
  target.append(wordmark, mark);
  const paths = new Set<string>();
  for (const [theme, artwork] of Object.entries(themeBrandPaths)) {
    target.dataset.theme = theme;
    target.dispatchEvent(new Event("themechange", { bubbles: true, composed: true }));
    for (const [variant, logo] of [["wordmark", wordmark], ["mark", mark]] as const) {
      expect(logo.getAttribute("viewBox")).toBe(artwork[variant].viewBox);
      expect(logo.querySelector("path")?.getAttribute("d")).toBe(artwork[variant].path);
      expect(logo.getAttribute("aria-label")).toBe("TC Jukebox");
      expect(artwork[variant].path).toMatch(/^M.+Z$/);
    }
    paths.add(artwork.wordmark.path);
  }
  expect(paths.size).toBe(6);
  target.dataset.theme = "standard";
  target.dispatchEvent(new Event("themechange"));
  expect(wordmark.querySelector("path")?.getAttribute("d")).toBe(brandPaths.wordmark.path);
  expect(host.shadowRoot).toBeNull();
});

it("updates the Preact logo on theme changes and restores the original outlines", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  try {
    await act(async () => { render(h(BrandLogo, { variant: "wordmark" }), container); });
    for (const [theme, artwork] of Object.entries(themeBrandPaths)) {
      await act(async () => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dispatchEvent(new Event("themechange"));
      });
      expect(container.querySelector("path")?.getAttribute("d")).toBe(artwork.wordmark.path);
    }
    await act(async () => {
      document.documentElement.dataset.theme = "neon";
      document.documentElement.dispatchEvent(new Event("themechange"));
    });
    expect(container.querySelector("path")?.getAttribute("d")).toBe(brandPaths.wordmark.path);
  } finally {
    render(null, container);
    container.remove();
  }
});
