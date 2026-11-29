export const MAX_BEAT_LOCK_SCORE = 99_999_999;

export function validBeatLockScore(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_BEAT_LOCK_SCORE ? value : 0;
}

export type BeatLockScoreResult = { ok: true; score: number; generation: string } | { ok: false; error: string };
