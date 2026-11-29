import { afterEach, expect, it, vi } from "vitest";
import { defaultSettings, readLocal } from "../src/shared/storage";
import { normalizeThemeSettings, parseCustomTheme } from "../src/shared/theme-settings";
import { portableVaultSettings } from "../src/shared/vault-settings-fields";

const custom = { id: "custom-sample", name: "Sample", accent: "#ABCDEF", surface: "#fefefe" };
afterEach(() => vi.unstubAllGlobals());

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
