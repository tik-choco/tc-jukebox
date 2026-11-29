import { isThemeColor } from "./theme-colors";

export type ThemeAppearance = "system" | "light" | "dark";

export interface CustomTheme {
  id: string;
  name: string;
  accent: string;
  surface: string;
}

export interface ThemeSettings {
  theme: string;
  appearance: ThemeAppearance;
  customThemes: CustomTheme[];
}

export const MAX_CUSTOM_THEMES = 8;
export const defaultThemeSettings: ThemeSettings = { theme: "standard", appearance: "system", customThemes: [] };

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Copy allowlisted data only. No imported string can become a CSS declaration. */
export function parseCustomTheme(value: unknown): CustomTheme {
  if (!record(value) || typeof value.id !== "string" || !/^custom-[a-zA-Z0-9-]{1,64}$/.test(value.id)
    || typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 40
    || /[\u0000-\u001f\u007f]/.test(value.name)
    || !isThemeColor(value.accent) || !isThemeColor(value.surface)) {
    throw new Error("テーマの名前は40文字以内、色は #rrggbb で指定してください。");
  }
  return { id: value.id, name: value.name.trim(), accent: value.accent.toLowerCase(), surface: value.surface.toLowerCase() };
}

export function normalizeThemeSettings(value: unknown): ThemeSettings {
  const raw = record(value) ? value : {};
  const customThemes: CustomTheme[] = [];
  if (Array.isArray(raw.customThemes)) {
    for (const candidate of raw.customThemes) {
      try {
        const theme = parseCustomTheme(candidate);
        if (!customThemes.some(saved => saved.id === theme.id)) customThemes.push(theme);
      } catch { /* Invalid saved entries fall back to the standard palette. */ }
      if (customThemes.length === MAX_CUSTOM_THEMES) break;
    }
  }
  return {
    theme: raw.theme === "neon" || customThemes.some(theme => theme.id === raw.theme) ? raw.theme as string : "standard",
    appearance: raw.appearance === "light" || raw.appearance === "dark" ? raw.appearance : "system",
    customThemes,
  };
}
