export function shouldAnimate(playing: boolean, paused: boolean, visible: boolean) {
  return playing && !paused && visible;
}

export type MotionPreference = "system" | "reduced" | "full";

export function reduceMotion(preference: MotionPreference, systemReducesMotion: boolean) {
  return preference === "system" ? systemReducesMotion : preference === "reduced";
}

export function createFlashLimiter() {
  const flashes: number[] = [];
  return (now: number, reduceFlashes: boolean) => {
    while (flashes.length && now - flashes[0] >= 1000) flashes.shift();
    const interval = reduceFlashes ? 1000 : 350;
    if (flashes.length >= 3 || now - (flashes.at(-1) ?? -Infinity) < interval) return false;
    flashes.push(now);
    return true;
  };
}

export interface BrightnessPreferences { reduceFlashes: boolean; reducedMotion: boolean }

export function brightnessChangePerSecond({ reduceFlashes, reducedMotion }: BrightnessPreferences) {
  return reducedMotion ? 0.08 : reduceFlashes ? 0.125 : 0.5;
}

/** All callers in one animation frame spend the same screen-average luminance budget. */
export function createBrightnessChangeLimiter() {
  let previous: number | undefined;
  let elapsed = 0;
  let spent = 0;
  let rate = Infinity;
  return (now: number, requested: number, preferences: BrightnessPreferences) => {
    if (previous !== now) {
      elapsed = previous === undefined || now < previous ? 0 : Math.min(100, now - previous) / 1000;
      previous = now;
      spent = 0;
      rate = Infinity;
    }
    rate = Math.min(rate, brightnessChangePerSecond(preferences));
    const accepted = Math.min(Math.max(0, requested), Math.max(0, elapsed * rate - spent));
    spent += accepted;
    return accepted;
  };
}
