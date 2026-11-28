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
