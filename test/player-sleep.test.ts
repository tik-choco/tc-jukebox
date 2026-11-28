import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData } from "../src/background/player";
import { createSleepTimer, SLEEP_ALARM } from "../src/background/sleep-timer";
import { defaultSettings } from "../src/shared/storage";

const outputs = ["tab", "embed", "local"] as const;
type Output = (typeof outputs)[number];
const options = { peers: {}, onlinePeerIds: new Set<string>(), network: "offline" as const };

describe("全再生先のスリープタイマー", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  async function setup(output: Output, repeat: "off" | "all" | "one", trackCount = 2) {
    const session: Record<string, unknown> = {};
    const data: PlayerData = {
      library: ["dummyVid001", "dummyVid002"].slice(0, trackCount).map((youtubeId, index) => ({
        track: output === "local"
          ? { id: `ai:${String(index + 1).repeat(64)}`, localAudioId: `ai:${String(index + 1).repeat(64)}`, title: youtubeId, artist: "ダミー", tags: [] }
          : { id: `yt:${youtubeId}`, youtubeId, title: youtubeId, artist: "ダミー", tags: [] },
        liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0,
      })),
      recommendations: [], settings: { ...defaultSettings, repeat },
      player: { queue: [], queueIndex: -1, source: "library" },
    };
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("chrome", {
      storage: { session: {
        get: async () => structuredClone(session),
        set: async (patch: Record<string, unknown>) => { Object.assign(session, patch); },
      } },
      alarms: { create: vi.fn(async () => {}), clear: vi.fn(async () => true) },
      tabs: { create: vi.fn(async () => ({ id: 7 })), update: vi.fn(async () => ({ id: 7 })),
        get: vi.fn(async () => ({ id: 7 })), remove: vi.fn(async () => {}) },
      runtime: { sendMessage: vi.fn(async message => { sent.push(message); return { ok: true }; }) },
    });
    const player = createPlayerController({
      getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
      changed: vi.fn(), onEnded: () => timer.ended(), ensureOffscreen: async () => {},
    });
    const timer = createSleepTimer({ pause: () => player.pause(), changed: vi.fn() });
    const panel = { postMessage(message: Record<string, unknown>) {
      sent.push(message);
      if (message.type === "embed-stop") player.panelStopped(panel, message.generation as number);
    } } as unknown as chrome.runtime.Port;
    if (output === "embed") await player.panelReady(panel);
    await player.play("library");
    if (output === "tab") await player.connectYoutube({ sender: { tab: { id: 7 } },
      postMessage: (message: Record<string, unknown>) => sent.push(message), onDisconnect: { addListener: vi.fn() },
    } as unknown as chrome.runtime.Port);
    async function event(ended: boolean) {
      const generation = session.playerGeneration as number;
      const track = data.player.queue[data.player.queueIndex];
      if (output === "local") return player.handleLocal({ target: "background", type: "local-audio-event",
        generation, id: track.localAudioId!, event: "state", position: ended ? 60 : 20, duration: 60, playing: !ended, ended });
      const state = { type: "state" as const, videoId: track.youtubeId!, currentTime: ended ? 60 : 20,
        duration: 60, paused: ended, ended };
      if (output === "embed") return player.handleEmbed(panel, generation, state);
      if (ended) return player.handleYoutube(7, { type: "yt-ended", videoId: track.youtubeId! });
      return player.handleYoutube(7, { ...state, type: "yt-state" });
    }
    await event(false);
    sent.length = 0;
    return { player, timer, data, session, sent, event };
  }

  it.each(outputs.flatMap(output => ["off", "all", "one"].map(repeat => [output, repeat] as const)))(
    "%s でリピート %s より曲終了タイマーを優先する", async (output, repeat) => {
      const { player, timer, data, session, sent, event } = await setup(output, repeat as "off" | "all" | "one");
      await timer.set("track-end");
      const generation = session.playerGeneration;
      await event(true);
      expect(data.player.queueIndex).toBe(0);
      expect(session.playerGeneration).toBe(generation);
      expect(data.library[0].plays).toBe(1);
      expect(timer.view).toBeUndefined();
      expect(await player.view(options)).toMatchObject({ playing: false });
      expect(sent.some(message => message.cmd === "pause")).toBe(true);
      await event(true);
      expect(data.library[0].plays).toBe(1);
    },
  );

  it.each(outputs)("%s で時刻指定が再生中の出力を一時停止する", async output => {
    const { player, timer, data, sent } = await setup(output, "one");
    await timer.set(15);
    vi.advanceTimersByTime(15 * 60_000);
    await timer.alarm(SLEEP_ALARM);
    expect(data.player.queueIndex).toBe(0);
    expect(sent.some(message => message.cmd === "pause")).toBe(true);
    expect(await player.view(options)).toMatchObject({ playing: false });
  });

  function expectStopped(output: Output, sent: Record<string, unknown>[]) {
    if (output === "tab") expect(chrome.tabs.remove).toHaveBeenCalledWith(7);
    else expect(sent.at(-1)).toMatchObject(output === "local"
      ? { type: "local-audio", cmd: "stop" } : { type: "embed-stop" });
  }

  it.each(["tab", "local"] as const)("%s で最後の曲を削除すると再生先を停止する", async output => {
    const { player, sent } = await setup(output, "off", 1);
    const { revision } = await player.queue({ type: "queue-state" });
    await expect(player.queue({ type: "queue-remove", index: 0, revision })).resolves.toMatchObject({ queue: [], queueIndex: -1 });
    expectStopped(output, sent);
    expect(await player.view(options)).toMatchObject({ queueLength: 0, playing: false, position: 0 });
  });

  it.each(outputs)("%s でキューが空のときにタイマーが発火すると残存する出力を停止する", async output => {
    const { player, timer, data, sent } = await setup(output, "off");
    await timer.set(15);
    data.player = { queue: [], queueIndex: -1, source: "library" };
    vi.advanceTimersByTime(15 * 60_000);
    await timer.alarm(SLEEP_ALARM);
    expectStopped(output, sent);
    expect(timer.view).toBeUndefined();
    expect(await player.view(options)).toMatchObject({ queueLength: 0, playing: false, position: 0 });
  });

  it.each(outputs)("%s で手動の次曲操作は曲終了タイマーを消費しない", async output => {
    const { player, timer, data, event } = await setup(output, "one");
    await timer.set("track-end");
    await player.command("next");
    expect(timer.view).toEqual({ trackEnd: true });
    expect(data.player.queueIndex).toBe(1);
    await event(true);
    expect(timer.view).toBeUndefined();
    expect(data.player.queueIndex).toBe(1);
    expect(await player.view(options)).toMatchObject({ playing: false });
  });
});
