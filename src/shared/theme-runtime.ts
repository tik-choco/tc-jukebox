import { generateTheme } from "./theme-colors";
import { defaultThemeSettings, normalizeThemeSettings } from "./theme-settings";
import type { ThemeSettings } from "./theme-settings";

const CACHE_KEY = "tc-jukebox-appearance-v1";

/** Apply before rendering. Content-script hosts never access the site's localStorage. */
export function installTheme(target: HTMLElement = document.documentElement, cache = true) {
  const preference = matchMedia("(prefers-color-scheme: dark)");
  let settings = defaultThemeSettings;
  let properties: string[] = [];
  let disposed = false;
  let revision = 0;

  function apply(next: ThemeSettings) {
    settings = next;
    const scheme = settings.appearance === "system" ? preference.matches ? "dark" : "light" : settings.appearance;
    const custom = settings.customThemes.find(theme => theme.id === settings.theme);
    target.dataset.theme = custom ? "custom" : settings.theme;
    target.dataset.appearance = scheme;
    target.style.colorScheme = scheme;
    for (const property of properties) target.style.removeProperty(property);
    properties = [];
    if (custom) {
      const { tokens } = generateTheme(custom, scheme);
      for (const [property, value] of Object.entries(tokens)) target.style.setProperty(property, value);
      properties = Object.keys(tokens);
    }
    target.dispatchEvent(new Event("themechange", { bubbles: true, composed: true }));
    if (cache) {
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(settings)); } catch { /* Storage may be disabled. */ }
    }
  }

  if (cache) {
    try { settings = normalizeThemeSettings(JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null")); } catch { /* Use the synchronous default. */ }
  }
  apply(settings);
  const osChanged = () => { if (settings.appearance === "system") apply(settings); };
  preference.addEventListener("change", osChanged);
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local" || !changes.settings || disposed) return;
    revision++;
    apply(normalizeThemeSettings(changes.settings.newValue));
  };
  chrome.storage.onChanged.addListener(changed);
  const refresh = () => {
    const request = ++revision;
    return chrome.storage.local.get(["settings"]).then(stored => {
      if (!disposed && revision === request) apply(normalizeThemeSettings(stored.settings));
    }).catch(() => { /* Keep the last validated cached palette on transient failures. */ });
  };
  const restored = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
  const hidden = (event: PageTransitionEvent) => { if (!event.persisted) dispose(); };
  const dispose = () => {
    disposed = true;
    preference.removeEventListener("change", osChanged);
    chrome.storage.onChanged.removeListener(changed);
    window.removeEventListener("pageshow", restored);
    window.removeEventListener("pagehide", hidden);
  };
  window.addEventListener("pageshow", restored);
  window.addEventListener("pagehide", hidden);
  return { ready: refresh(), dispose };
}
