// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { installTheme } from "../src/shared/theme-runtime";
import { THEME_PRESETS } from "../src/shared/theme-colors";

type Changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; localStorage.clear(); vi.unstubAllGlobals(); });

function environment(stored: unknown = {}, get = async (): Promise<unknown> => ({ settings: stored })) {
  let changed: Changed = () => undefined;
  let osChanged: () => void = () => undefined;
  const preference = { matches: false, addEventListener: (_: string, listener: () => void) => { osChanged = listener; }, removeEventListener: vi.fn() };
  vi.stubGlobal("matchMedia", () => preference);
  vi.stubGlobal("chrome", { storage: {
    local: { get },
    onChanged: { addListener: (listener: Changed) => { changed = listener; }, removeListener: vi.fn() },
  } });
  return {
    change: (settings: unknown) => changed({ settings: { newValue: settings } }, "local"),
    os: (dark: boolean) => { preference.matches = dark; osChanged(); },
  };
}

it("updates surfaces for storage and OS changes while respecting explicit appearance", async () => {
  const env = environment({ theme: "neon" });
  const target = document.createElement("div");
  const runtime = installTheme(target, false);
  dispose = runtime.dispose;
  expect(target.dataset.theme).toBe("standard");
  await runtime.ready;
  expect(target.dataset.theme).toBe("neon");
  env.os(true);
  expect(target.dataset.appearance).toBe("dark");
  env.change({ theme: "standard", appearance: "light" });
  env.os(true);
  expect(target.dataset.appearance).toBe("light");
  expect(target.dataset.theme).toBe("standard");
});

it("applies all preset attributes to the extension root and the mini-player shadow root", async () => {
  const host = document.createElement("div");
  const themeRoot = document.createElement("div");
  host.attachShadow({ mode: "closed" }).append(themeRoot);
  for (const [target, cache] of [[document.documentElement, true], [themeRoot, false]] as const) {
    const env = environment();
    const runtime = installTheme(target, cache);
    try {
      await runtime.ready;
      for (const { id } of THEME_PRESETS) {
        for (const appearance of ["light", "dark"]) {
          env.change({ theme: id, appearance });
          expect(target.dataset.theme).toBe(id);
          expect(target.dataset.appearance).toBe(appearance);
          expect(target.style.colorScheme).toBe(appearance);
        }
      }
      expect(host.dataset.theme).toBeUndefined();
    } finally {
      runtime.dispose();
      delete target.dataset.theme;
      delete target.dataset.appearance;
      target.style.removeProperty("color-scheme");
    }
  }
});

it("removes custom inline tokens when switching presets and keeps site storage untouched", async () => {
  const custom = { id: "custom-a", name: "A", accent: "#ffffff", surface: "#000000" };
  const env = environment({ theme: custom.id, customThemes: [custom] });
  const target = document.createElement("div");
  const runtime = installTheme(target, false);
  dispose = runtime.dispose;
  await runtime.ready;
  expect(target.dataset.theme).toBe("custom");
  expect(target.style.getPropertyValue("--color-primary")).toMatch(/^#[0-9a-f]{6}$/i);
  env.change({ theme: "neon" });
  expect(target.style.getPropertyValue("--color-primary")).toBe("");
  expect(localStorage.length).toBe(0);
});

it("keeps a newer storage change when the initial read resolves late", async () => {
  let resolve: (value: unknown) => void = () => undefined;
  const env = environment({}, () => new Promise<unknown>(done => { resolve = done; }));
  const target = document.createElement("div");
  const runtime = installTheme(target, false);
  dispose = runtime.dispose;
  env.change({ theme: "neon", appearance: "dark" });
  resolve({ settings: { theme: "standard" } });
  await runtime.ready;
  expect(target.dataset.theme).toBe("neon");
  expect(target.dataset.appearance).toBe("dark");
});
