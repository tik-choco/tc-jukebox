import { localizedMessage as t } from "../../shared/localized-message";
import { useEffect, useRef, useState } from "preact/hooks";
import type { MotionPreference } from "./policy";

export const visualizerModes = { ball: t("preferencesNoiseSphere"), spray: t("preferencesSpray"), spectrum: t("preferencesSpectrum") } as const;
export type VisualizerMode = keyof typeof visualizerModes;

interface Preferences {
  mode: VisualizerMode;
  intensity: number;
  glitch: number;
  reduceFlashes: boolean;
  scanlines: boolean;
  motion: MotionPreference;
}

const key = "visualizerPreferences";
const defaults: Preferences = { mode: "ball", intensity: 0.75, glitch: 0.35, reduceFlashes: true, scanlines: false, motion: "system" };

function amount(input: unknown, fallback: number) {
  return typeof input === "number" && Number.isFinite(input) ? Math.max(0, Math.min(1, input)) : fallback;
}

export function readPreferences(input: unknown): Preferences {
  const raw = input && typeof input === "object" ? input as Partial<Preferences> : {};
  return {
    mode: raw.mode && Object.hasOwn(visualizerModes, raw.mode) ? raw.mode : defaults.mode,
    intensity: amount(raw.intensity, defaults.intensity),
    glitch: amount(raw.glitch, defaults.glitch),
    reduceFlashes: typeof raw.reduceFlashes === "boolean" ? raw.reduceFlashes : defaults.reduceFlashes,
    scanlines: raw.scanlines === true,
    motion: raw.motion === "reduced" || raw.motion === "full" ? raw.motion : defaults.motion,
  };
}

export function useVisualizerPreferences() {
  const [preferences, setPreferences] = useState(defaults);
  const current = useRef(defaults);
  const revision = useRef(0);
  const publish = (next: Preferences) => { current.current = next; setPreferences(next); };
  useEffect(() => {
    let active = true;
    const storage = chrome.storage?.local;
    const changes = chrome.storage?.onChanged;
    const requestRevision = revision.current;
    const changed = (update: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !Object.hasOwn(update, key)) return;
      revision.current++;
      publish(readPreferences(update[key].newValue));
    };
    changes?.addListener(changed);
    void storage?.get(key).then(data => {
      if (active && revision.current === requestRevision) publish(readPreferences(data[key]));
    }).catch(() => undefined);
    return () => { active = false; changes?.removeListener(changed); };
  }, []);
  const update = (changes: Partial<Preferences>) => {
    revision.current++;
    const next = readPreferences({ ...current.current, ...changes });
    publish(next);
    void chrome.storage?.local?.set({ [key]: next }).catch(() => undefined);
  };
  return { preferences, update };
}
