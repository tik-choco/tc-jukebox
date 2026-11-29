/** Theme seeds are data only. Never accept CSS values or expressions here. */
export type ThemeAppearance = "light" | "dark";
export type ThemePresetId = "standard" | "neon";
export interface CustomThemeSeed { accent: string; surface: string }
export const THEME_PRESETS = [
  { id: "standard", name: { ja: "標準", en: "Standard" }, seed: { accent: "#52677d", surface: "#808080" } },
  { id: "neon", name: { ja: "ネオン", en: "Neon" }, seed: { accent: "#d91b9b", surface: "#79618d" } },
] as const;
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
