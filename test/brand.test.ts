// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it } from "vitest";
import { BrandLogo, createBrandLogo } from "../src/shared/brand";
import { brandPaths, standardBrandPaths, themeBrandPaths } from "../src/shared/brand-paths";

afterEach(() => { delete document.documentElement.dataset.theme; });

function expectGradient(logo: Element | null, theme: string) {
  const peach = theme === "peach-sky";
  const gradient = logo?.querySelector("linearGradient");
  expect(gradient?.getAttribute("x1")).toBe("0%");
  expect(gradient?.getAttribute("y1")).toBe("0%");
  expect(gradient?.getAttribute("x2")).toBe("100%");
  expect(gradient?.getAttribute("y2")).toBe(peach ? "100%" : "0%");
  expect(Array.from(gradient?.children ?? [], stop => stop.getAttribute("offset"))).toEqual(
    peach ? ["0%", "50%", "100%"] : ["0%", "100%"],
  );
  expect(logo?.classList.contains("brand-logo--peach-sky")).toBe(peach);
}

it("uses Poppins SemiBold wordmark and mark for Standard and the initial theme", () => {
  for (const theme of [undefined, "standard"]) {
    const target = document.createElement("div");
    if (theme) target.dataset.theme = theme;
    for (const variant of ["wordmark", "mark"] as const) {
      const logo = createBrandLogo(variant, target);
      expect(logo.getAttribute("viewBox")).toBe(standardBrandPaths[variant].viewBox);
      expect(logo.querySelector("path")?.getAttribute("d")).toBe(standardBrandPaths[variant].path);
      expect(standardBrandPaths[variant].path).not.toBe(brandPaths[variant].path);
      expect(standardBrandPaths[variant].path).toMatch(/^M.+Z$/);
    }
  }
});

it("preserves the Mr Dafoe outlines for Neon, Miami Neon, custom and unknown themes", () => {
  for (const theme of ["neon", "miami-neon-86", "custom", "unknown", ""]) {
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
      expectGradient(logo, theme);
      expect(artwork[variant].path).toMatch(/^M.+Z$/);
    }
    paths.add(artwork.wordmark.path);
  }
  expect(paths.size).toBe(8);
  for (const theme of ["standard", undefined]) {
    if (theme) target.dataset.theme = theme;
    else delete target.dataset.theme;
    target.dispatchEvent(new Event("themechange"));
    for (const [variant, logo] of [["wordmark", wordmark], ["mark", mark]] as const) {
      expect(logo.getAttribute("viewBox")).toBe(standardBrandPaths[variant].viewBox);
      expect(logo.querySelector("path")?.getAttribute("d")).toBe(standardBrandPaths[variant].path);
      expectGradient(logo, "standard");
    }
  }
  expect(host.shadowRoot).toBeNull();
});

it("updates both Preact logos between Poppins Standard and the other theme outlines", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  try {
    await act(async () => {
      render(h("div", null, h(BrandLogo, { variant: "wordmark" }), h(BrandLogo, { variant: "mark" })), container);
    });
    for (const variant of ["wordmark", "mark"] as const) {
      expect(container.querySelector(`.brand-logo--${variant} path`)?.getAttribute("d")).toBe(standardBrandPaths[variant].path);
    }
    const themes = { ...themeBrandPaths, neon: brandPaths, "miami-neon-86": brandPaths, custom: brandPaths, standard: standardBrandPaths };
    for (const [theme, artwork] of Object.entries(themes)) {
      await act(async () => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dispatchEvent(new Event("themechange"));
      });
      for (const variant of ["wordmark", "mark"] as const) {
        const logo = container.querySelector(`.brand-logo--${variant}`);
        expect(logo?.getAttribute("viewBox")).toBe(artwork[variant].viewBox);
        expect(logo?.querySelector("path")?.getAttribute("d")).toBe(artwork[variant].path);
        expectGradient(logo, theme);
      }
    }
    await act(async () => {
      delete document.documentElement.dataset.theme;
      document.documentElement.dispatchEvent(new Event("themechange"));
    });
    for (const variant of ["wordmark", "mark"] as const) {
      expect(container.querySelector(`.brand-logo--${variant} path`)?.getAttribute("d")).toBe(standardBrandPaths[variant].path);
    }
  } finally {
    render(null, container);
    container.remove();
  }
});
