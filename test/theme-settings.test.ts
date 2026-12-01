import { afterEach, expect, it, vi } from "vitest";
import { defaultSettings, readLocal, writeLocal } from "../src/shared/storage";
import { THEME_PRESETS } from "../src/shared/theme-colors";
import { normalizeThemeSettings, parseCustomTheme } from "../src/shared/theme-settings";
import { portableVaultSettings } from "../src/shared/vault-settings-fields";

const custom = { id: "custom-sample", name: "Sample", accent: "#ABCDEF", surface: "#fefefe" };
afterEach(() => vi.unstubAllGlobals());

it("normalizes all eleven preset IDs and falls back to Standard for unknown IDs", () => {
  const ids = ["standard", "neon", "miami-neon-86", "new-york-concrete", "los-angeles-92",
    "san-francisco-fog", "las-vegas-jackpot", "los-angeles-money", "miami-sunset", "mint-night", "peach-sky"];
  expect(THEME_PRESETS.map(preset => preset.id)).toEqual(ids);
  for (const theme of ids) {
    for (const appearance of ["light", "dark", "system"]) {
      expect(normalizeThemeSettings({ theme, appearance })).toEqual({ theme, appearance, customThemes: [] });
    }
  }
  expect(normalizeThemeSettings({ theme: "miami-neon-87", appearance: "dark" }).theme).toBe("standard");
});

it.each([
  ["mint-night", "Mint Night", { accent: "#18A862", surface: "#1A1E1C" }],
  ["peach-sky", "Peach Sky", { accent: "#E0609A", surface: "#1E1B22" }],
] as const)("saves and restores %s with each appearance", async (theme, name, seed) => {
  let stored = {};
  vi.stubGlobal("chrome", { storage: { local: {
    get: async () => structuredClone(stored),
    set: async (patch: object) => { stored = { ...stored, ...structuredClone(patch) }; },
  } } });
  expect(THEME_PRESETS.find(preset => preset.id === theme)).toMatchObject({ name: { ja: name, en: name }, seed });
  for (const appearance of ["light", "dark", "system"] as const) {
    await writeLocal({ settings: { ...defaultSettings, theme, appearance, customThemes: [custom] } });
    expect((await readLocal()).settings).toMatchObject({ theme, appearance, customThemes: [{ ...custom, accent: "#abcdef" }] });
  }
});

it("loads Standard and system appearance for existing users and invalid settings", async () => {
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ settings: { theme: "missing", appearance: "sepia", customThemes: null } }) } } });
  expect((await readLocal()).settings).toMatchObject({ theme: "standard", appearance: "system", customThemes: [] });
  expect(normalizeThemeSettings(undefined)).toEqual({ theme: "standard", appearance: "system", customThemes: [] });
});

it("validates theme seeds, bounds names and copies only known keys", () => {
  expect(parseCustomTheme({ ...custom, name: " Sample ", css: "color:red" })).toEqual({ ...custom, name: "Sample", accent: "#abcdef" });
  for (const patch of [{ accent: "red" }, { surface: "#fff; color:red" }, { accent: "#fff" }, { name: "a".repeat(41) }, { name: "\n" }, { id: "neon" }]) {
    expect(() => parseCustomTheme({ ...custom, ...patch })).toThrow();
  }
});

it("drops malformed and duplicate saved themes, limits eight, and resolves deleted selections", () => {
  const customThemes = [null, custom, custom, ...Array.from({ length: 10 }, (_, i) => ({ ...custom, id: `custom-${i}` }))];
  const settings = normalizeThemeSettings({ theme: custom.id, appearance: "dark", customThemes });
  expect(settings.customThemes).toHaveLength(8);
  expect(settings.theme).toBe(custom.id);
  expect(settings.appearance).toBe("dark");
  expect(normalizeThemeSettings({ ...settings, customThemes: [] }).theme).toBe("standard");
});

it("keeps appearance and personal palettes outside the portable vault settings", () => {
  const settings = { ...defaultSettings, theme: custom.id, customThemes: [custom], appearance: "dark" as const };
  const portable = portableVaultSettings(settings);
  expect(portable).not.toHaveProperty("theme");
  expect(portable).not.toHaveProperty("appearance");
  expect(portable).not.toHaveProperty("customThemes");
});
