export const DEFAULT_VOLUME = 80;
export const VOLUME_STEP = 5;

export function isVolume(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}
