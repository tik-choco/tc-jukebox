/** Theme seeds are data only. Never accept CSS values or expressions here. */
export type ThemeAppearance = "light" | "dark";
export interface CustomThemeSeed { accent: string; surface: string }
interface ThemeSwatch { primary: string; secondary: string; accent: string; surface: string }

export const THEME_PRESETS = [
  { id: "standard", name: { ja: "標準", en: "Standard" }, seed: { accent: "#2563eb", surface: "#f6f6f7" }, swatches: {
    light: { primary: "#2563eb", secondary: "#64748b", accent: "#b45309", surface: "#ffffff" },
    dark: { primary: "#8ab4f8", secondary: "#94a3b8", accent: "#fbbf24", surface: "#1c1c1f" },
  } },
  { id: "neon", name: { ja: "ネオン", en: "Neon" }, seed: { accent: "#d91b9b", surface: "#79618d" }, swatches: {
    light: { primary: "#d91b9b", secondary: "#00a8b5", accent: "#f26419", surface: "#ffffff" },
    dark: { primary: "#ff33cc", secondary: "#00f5ff", accent: "#ff8c00", surface: "#1e0e38" },
  } },
  { id: "miami-neon-86", name: { ja: "Miami Neon '86", en: "Miami Neon '86" }, seed: { accent: "#D81B7A", surface: "#1E1242" }, swatches: {
    light: { primary: "#D81B7A", secondary: "#008FA3", accent: "#E0661A", surface: "#FFFFFF" },
    dark: { primary: "#FF2E97", secondary: "#00E5FF", accent: "#FF8A3D", surface: "#1E1242" },
  } },
  { id: "new-york-concrete", name: { ja: "New York Concrete", en: "New York Concrete" }, seed: { accent: "#44596B", surface: "#2A3036" }, swatches: {
    light: { primary: "#44596B", secondary: "#736445", accent: "#F2C230", surface: "#FFFFFF" },
    dark: { primary: "#7C96AB", secondary: "#A8956F", accent: "#F2C230", surface: "#2A3036" },
  } },
  { id: "los-angeles-92", name: { ja: "Los Angeles '92", en: "Los Angeles '92" }, seed: { accent: "#B85F0E", surface: "#221E1A" }, swatches: {
    light: { primary: "#B85F0E", secondary: "#1F6E2B", accent: "#6A2F8F", surface: "#FFFAF0" },
    dark: { primary: "#E8892B", secondary: "#3FA34D", accent: "#9B5FC0", surface: "#221E1A" },
  } },
  { id: "san-francisco-fog", name: { ja: "San Francisco Fog", en: "San Francisco Fog" }, seed: { accent: "#3F6B80", surface: "#1F2A32" }, swatches: {
    light: { primary: "#3F6B80", secondary: "#C0392B", accent: "#B87A14", surface: "#FFFFFF" },
    dark: { primary: "#7FA3B5", secondary: "#E0533F", accent: "#E8B04A", surface: "#1F2A32" },
  } },
  { id: "las-vegas-jackpot", name: { ja: "Las Vegas Jackpot", en: "Las Vegas Jackpot" }, seed: { accent: "#9A6F00", surface: "#1C1717" }, swatches: {
    light: { primary: "#9A6F00", secondary: "#C81E1E", accent: "#17794A", surface: "#FFFFFF" },
    dark: { primary: "#FFC72C", secondary: "#FF3B3B", accent: "#2FBF71", surface: "#1C1717" },
  } },
  { id: "los-angeles-money", name: { ja: "Los Angeles Money", en: "Los Angeles Money" }, seed: { accent: "#3D7A27", surface: "#22262A" }, swatches: {
    light: { primary: "#3D7A27", secondary: "#2579A0", accent: "#C4621A", surface: "#FFFFFF" },
    dark: { primary: "#6DB84F", secondary: "#65B4D4", accent: "#FFA357", surface: "#22262A" },
  } },
  { id: "miami-sunset", name: { ja: "Miami Sunset", en: "Miami Sunset" }, seed: { accent: "#C81E70", surface: "#2A1547" }, swatches: {
    light: { primary: "#C81E70", secondary: "#6B2FA8", accent: "#D96A12", surface: "#FFFFFF" },
    dark: { primary: "#F0338D", secondary: "#FF9A3C", accent: "#FFD166", surface: "#2A1547" },
  } },
  { id: "mint-night", name: { ja: "Mint Night", en: "Mint Night" }, seed: { accent: "#18A862", surface: "#1A1E1C" }, swatches: {
    light: { primary: "#18A862", secondary: "#5E6662", accent: "#0E7A55", surface: "#FFFFFF" },
    dark: { primary: "#24D17F", secondary: "#AEB5B1", accent: "#A7E8C9", surface: "#1A1E1C" },
  } },
  { id: "peach-sky", name: { ja: "Peach Sky", en: "Peach Sky" }, seed: { accent: "#E0609A", surface: "#1E1B22" }, swatches: {
    light: { primary: "#E0609A", secondary: "#4A6CF0", accent: "#E8794A", surface: "#FFFFFF" },
    dark: { primary: "#F984B6", secondary: "#7C95FF", accent: "#FF9A6B", surface: "#1E1B22" },
  } },
] as const satisfies readonly { id: string; name: { ja: string; en: string }; seed: CustomThemeSeed; swatches: Record<ThemeAppearance, ThemeSwatch> }[];

export type ThemePresetId = (typeof THEME_PRESETS)[number]["id"];
export function isThemeColor(value: unknown): value is string {
  return typeof value === "string" && value.length === 7 && /^#[0-9a-f]{6}$/i.test(value);
}
type RGB = [number, number, number];
const channels = (hex: string): RGB => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)) as RGB;
const hex = (rgb: RGB): string => "#" + rgb.map(value => Math.round(value).toString(16).padStart(2, "0")).join("");
function mix(first: string, second: string, amount: number): string {
  const a = channels(first), b = channels(second);
  return hex(a.map((value, index) => value + (b[index] - value) * amount) as RGB);
}
export function themeContrast(first: string, second: string): number {
  const luminance = (color: string) => channels(color).reduce((sum, value, index) => {
    const channel = value / 255;
    const linear = channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    return sum + linear * [.2126, .7152, .0722][index];
  }, 0);
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
function legible(color: string, backgrounds: string[], target: number, endpoint: string): string {
  if (backgrounds.every(background => themeContrast(color, background) >= target)) return color;
  // Search along a bounded path toward black/white. The rounded output is checked,
  // so the guarantee also holds for the actual six-digit CSS color.
  for (let step = 1; step <= 255; step++) {
    const candidate = mix(color, endpoint, step / 255);
    if (backgrounds.every(background => themeContrast(candidate, background) >= target)) return candidate;
  }
  return endpoint;
}
function hue(color: string): number {
  const [r, g, b] = channels(color).map(value => value / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  if (!delta) return 180;
  const sector = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return (sector * 60 + 360) % 360;
}
function hueDistance(first: number, second: number): number {
  const difference = Math.abs(first - second);
  return Math.min(difference, 360 - difference);
}
/** Generate an opaque, quiet palette with one user-selected accent. */
export function generateTheme(seed: CustomThemeSeed, scheme: ThemeAppearance): { tokens: Record<string, string>; adjusted: boolean } {
  const accent = isThemeColor(seed?.accent) ? seed.accent.toLowerCase() : THEME_PRESETS[0].seed.accent;
  const tint = isThemeColor(seed?.surface) ? seed.surface.toLowerCase() : THEME_PRESETS[0].seed.surface;
  const dark = scheme === "dark";
  const paper = dark ? "#111111" : "#ffffff", ink = dark ? "#ffffff" : "#000000";
  const surfaces = (dark ? [.015, .025, .055, .075, .095, .12, .15, .18] : [.035, 0, .045, 0, .012, .022, .035, .045])
    .map(amount => mix(paper, tint, amount));
  const text = legible(mix(ink, tint, .12), surfaces, 11, ink);
  const muted = legible(mix(ink, tint, .5), surfaces, 9, ink);
  const primary = legible(accent, surfaces, dark ? 9 : 7.5, ink);
  const onPrimary = dark ? "#111111" : "#ffffff";
  const primaryContainer = mix(paper, accent, dark ? .14 : .07);
  const onContainer = legible(primary, [primaryContainer], 8, ink);
  // Keep destructive actions chromatically separate even for a red accent.
  const accentHue = hue(primary);
  const red = "#b32635", amber = "#846000", purple = "#7034a0";
  let errorSeed = red;
  if (hueDistance(accentHue, hue(red)) < 32) {
    errorSeed = hueDistance(accentHue, hue(amber)) >= hueDistance(accentHue, hue(purple)) ? amber : purple;
  }
  const error = legible(errorSeed, surfaces, dark ? 9 : 7.5, ink);
  const errorContainer = mix(paper, errorSeed, .09);
  const onErrorContainer = legible(error, [errorContainer], 8, ink);
  const outline = legible(mix(ink, tint, .62), surfaces, 4.5, ink);
  const tokens: Record<string, string> = {};
  const set = (names: string[], value: string) => { for (const name of names) tokens["--" + name] = value; };
  ["background", "surface", "surface-variant", "surface-container-lowest", "surface-container-low", "surface-container", "surface-container-high", "surface-container-highest"]
    .forEach((name, index) => set(["color-" + name], surfaces[index]));
  set(["color-on-surface", "color-primary-state", "glass-on-surface"], text);
  set(["color-on-surface-variant", "color-on-disabled", "glass-on-surface-variant"], muted);
  set(["color-primary", "color-primary-text", "color-action", "color-secondary", "color-accent", "color-accent-text", "color-tertiary", "color-sub", "color-sub-text", "color-focus", "glass-on-action", "color-chart-peer"], primary);
  set(["color-on-primary", "color-on-secondary", "color-on-accent", "color-on-tertiary", "color-on-sub"], onPrimary);
  set(["color-primary-container", "color-secondary-container", "color-tertiary-container"], primaryContainer);
  set(["color-on-primary-container", "color-on-secondary-container", "color-on-tertiary-container"], onContainer);
  set(["color-outline", "color-outline-variant", "glass-outline"], outline);
  set(["color-error", "color-error-action", "glass-on-error"], error);
  set(["color-on-error"], onPrimary);
  set(["color-error-container"], errorContainer);
  set(["color-on-error-container"], onErrorContainer);
  set(["color-inverse-surface"], dark ? "#f4f4f4" : "#202020");
  set(["color-inverse-on-surface"], dark ? "#202020" : "#f4f4f4");
  set(["color-success"], legible(dark ? "#5eae88" : "#285f47", surfaces, 7.5, ink));
  set(["color-warning"], legible(dark ? "#c9a877" : "#765320", surfaces, 7.5, ink));
  set(["color-video-background"], "#000000");
  set(["color-scrim"], dark ? "rgb(0 0 0 / 65%)" : "rgb(0 0 0 / 40%)");
  set(["glass-progress-rail"], surfaces[6]);
  set(["glass-opacity"], "100%");
  set(["glass-highlight"], "transparent");
  set(["glass-shadow"], "rgb(0 0 0 / 10%)");
  set(["artwork-light-opacity"], "0%");
  set(["artwork-scrim-opacity"], "100%");
  set(["theme-logo-start", "theme-logo-end"], text);
  set(["theme-logo-glow"], "none");
  return { tokens, adjusted: primary !== accent || !isThemeColor(seed?.accent) || !isThemeColor(seed?.surface) };
}
