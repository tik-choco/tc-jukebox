import { localizedMessage as t } from "../shared/localized-message";
import { isSleepTimerValue, type SleepTimerValue, type SleepTimerView } from "../shared/sleep-timer";

export const SLEEP_ALARM = "player-sleep-timer";
const storageKey = "playerSleepTimer";

export function createSleepTimer(dependencies: { pause(): Promise<void>; changed(): void }) {
  let state: SleepTimerView | undefined;

  async function persist() {
    await chrome.storage.session.set({ [storageKey]: state ?? null });
    dependencies.changed();
  }

  async function cancel() {
    await chrome.alarms.clear(SLEEP_ALARM);
    state = undefined;
    await persist();
  }

  async function expire() {
    // Keep the saved deadline if the output cannot be paused, allowing a retry.
    await dependencies.pause();
    await cancel();
  }

  async function arm() {
    if (!state?.deadline) return;
    if (state.deadline <= Date.now()) await expire();
    else await chrome.alarms.create(SLEEP_ALARM, { when: state.deadline });
  }

  return {
    get view(): SleepTimerView | undefined { return state ? { ...state } : undefined; },
    async initialize() {
      const saved = (await chrome.storage.session.get(storageKey))[storageKey] as SleepTimerView | null | undefined;
      if (saved && typeof saved === "object" && saved.trackEnd === true && saved.deadline === undefined) {
        state = { trackEnd: true };
      } else if (saved && typeof saved === "object" && typeof saved.deadline === "number"
        && Number.isSafeInteger(saved.deadline) && saved.deadline > 0 && saved.trackEnd === undefined) {
        state = { deadline: saved.deadline };
      } else state = undefined;
      if (state?.deadline) await arm();
      else await chrome.alarms.clear(SLEEP_ALARM);
    },
    async set(value: SleepTimerValue) {
      if (!isSleepTimerValue(value)) throw new Error(t("sleepTimerCheckTheSleepTimerDuration"));
      if (value === null) return cancel();
      await chrome.alarms.clear(SLEEP_ALARM);
      state = value === "track-end" ? { trackEnd: true } : { deadline: Date.now() + value * 60_000 };
      await persist();
      await arm();
    },
    async ended(): Promise<boolean> {
      if (!state?.trackEnd && !(state?.deadline && state.deadline <= Date.now())) return false;
      await expire();
      return true;
    },
    async alarm(name: string) {
      if (name === SLEEP_ALARM && state?.deadline) await arm();
    },
    cancel,
  };
}
