import { localizedMessage as t } from "./localized-message";
import { isThemeColor, THEME_PRESETS } from "./theme-colors";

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
    throw new Error(t("themeSettingsUseAThemeNameOfUpTo40"));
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
  const theme = typeof raw.theme === "string" && (THEME_PRESETS.some(preset => preset.id === raw.theme)
    || customThemes.some(custom => custom.id === raw.theme)) ? raw.theme : defaultThemeSettings.theme;
  return {
    theme,
    appearance: raw.appearance === "light" || raw.appearance === "dark" ? raw.appearance : "system",
    customThemes,
  };
}
