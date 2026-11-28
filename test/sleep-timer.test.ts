import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSleepTimer, SLEEP_ALARM } from "../src/background/sleep-timer";
import { SLEEP_MINUTES, type SleepTimerValue } from "../src/shared/sleep-timer";

describe("スリープタイマー", () => {
  let session: Record<string, unknown>;
  let pause: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let changed: ReturnType<typeof vi.fn<() => void>>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    session = {};
    pause = vi.fn(async () => {});
    changed = vi.fn();
    vi.stubGlobal("chrome", {
      storage: { session: {
        get: vi.fn(async () => structuredClone(session)),
        set: vi.fn(async patch => { Object.assign(session, patch); }),
      } },
      alarms: { create: vi.fn(async () => {}), clear: vi.fn(async () => true) },
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const setup = () => createSleepTimer({ pause, changed });

  it.each(SLEEP_MINUTES)("%i 分の期限を保存し、期限に停止する", async minutes => {
    const timer = setup();
    const deadline = Date.now() + minutes * 60_000;
    await timer.set(minutes);
    expect(timer.view).toEqual({ deadline });
    expect(chrome.alarms.create).toHaveBeenLastCalledWith(SLEEP_ALARM, { when: deadline });
    expect(session.playerSleepTimer).toEqual({ deadline });
    await timer.alarm("unrelated-dummy-alarm");
    expect(pause).not.toHaveBeenCalled();
    vi.setSystemTime(deadline);
    await timer.alarm(SLEEP_ALARM);
    expect(pause).toHaveBeenCalledOnce();
    expect(timer.view).toBeUndefined();
    expect(session.playerSleepTimer).toBeNull();
    await timer.alarm(SLEEP_ALARM);
    expect(pause).toHaveBeenCalledOnce();
  });

  it("現在の曲の終了で停止し、一度だけ消費する", async () => {
    const timer = setup();
    await timer.set("track-end");
    expect(timer.view).toEqual({ trackEnd: true });
    expect(chrome.alarms.create).not.toHaveBeenCalled();
    expect(await timer.ended()).toBe(true);
    expect(await timer.ended()).toBe(false);
    expect(pause).toHaveBeenCalledOnce();
  });

  it.each([30, "track-end"] as const)("%s を取り消すと終了や古いアラームで停止しない", async value => {
    const timer = setup();
    await timer.set(value);
    await timer.set(null);
    vi.advanceTimersByTime(100 * 60_000);
    await timer.alarm(SLEEP_ALARM);
    expect(await timer.ended()).toBe(false);
    expect(pause).not.toHaveBeenCalled();
    expect(session.playerSleepTimer).toBeNull();
  });

  it("worker 再起動で将来の期限とアラームを復元する", async () => {
    await setup().set(45);
    const restored = setup();
    vi.advanceTimersByTime(10 * 60_000);
    await restored.initialize();
    expect(restored.view).toEqual(session.playerSleepTimer);
    expect(chrome.alarms.create).toHaveBeenLastCalledWith(SLEEP_ALARM, { when: Date.now() + 35 * 60_000 });
    expect(pause).not.toHaveBeenCalled();
  });

  it("worker 再起動で期限切れなら直ちに停止する", async () => {
    await setup().set(15);
    vi.advanceTimersByTime(16 * 60_000);
    const restored = setup();
    await restored.initialize();
    expect(pause).toHaveBeenCalledOnce();
    expect(restored.view).toBeUndefined();
  });

  it("worker 再起動でも曲の終了を待つ設定を復元する", async () => {
    await setup().set("track-end");
    const restored = setup();
    await restored.initialize();
    expect(pause).not.toHaveBeenCalled();
    expect(await restored.ended()).toBe(true);
    expect(pause).toHaveBeenCalledOnce();
  });

  it("期限前の古いアラームは新しい期限を維持する", async () => {
    const timer = setup();
    await timer.set(15);
    await timer.set(90);
    vi.advanceTimersByTime(15 * 60_000);
    await timer.alarm(SLEEP_ALARM);
    expect(pause).not.toHaveBeenCalled();
    expect(chrome.alarms.create).toHaveBeenLastCalledWith(SLEEP_ALARM, { when: Date.now() + 75 * 60_000 });
  });

  it("停止に失敗した期限を保持し、次の復元で再試行する", async () => {
    const timer = setup();
    await timer.set(15);
    vi.advanceTimersByTime(16 * 60_000);
    pause.mockRejectedValueOnce(new Error("dummy output unavailable"));
    await expect(timer.alarm(SLEEP_ALARM)).rejects.toThrow();
    expect(session.playerSleepTimer).toEqual(timer.view);
    await setup().initialize();
    expect(pause).toHaveBeenCalledTimes(2);
    expect(session.playerSleepTimer).toBeNull();
  });

  it.each([0, -1, 10, 1.5, NaN, Infinity, "15", {}, undefined])("不正な値 %s を拒否する", async value => {
    const timer = setup();
    await expect(timer.set(value as SleepTimerValue)).rejects.toThrow();
    expect(timer.view).toBeUndefined();
    expect(chrome.storage.session.set).not.toHaveBeenCalled();
  });

  it.each([{ deadline: NaN }, { deadline: -1 }, { deadline: "dummy" }, { trackEnd: "true" }, []])("不正な保存状態 %s を破棄する", async value => {
    session.playerSleepTimer = value;
    const timer = setup();
    await timer.initialize();
    expect(timer.view).toBeUndefined();
    expect(pause).not.toHaveBeenCalled();
  });
});
