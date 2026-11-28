export const SLEEP_MINUTES = [15, 30, 45, 60, 90] as const;
export type SleepTimerValue = (typeof SLEEP_MINUTES)[number] | "track-end" | null;
export interface SleepTimerView { deadline?: number; trackEnd?: true }
export interface SleepTimerRequest { type: "sleep-timer"; value: SleepTimerValue }

export function isSleepTimerValue(value: unknown): value is SleepTimerValue {
  return value === null || value === "track-end" || SLEEP_MINUTES.some(minutes => minutes === value);
}
