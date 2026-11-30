import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData } from "../src/background/player";
import { defaultSettings } from "../src/shared/storage";
import type { LocalAudioRequest } from "../src/shared/local-audio";

describe("ローカル AI 曲の再生", () => {
  let data: PlayerData;
  let session: Record<string, unknown>;
  let sent: LocalAudioRequest[];
  let player: ReturnType<typeof createPlayerController>;
  const viewOptions = { peers: {}, onlinePeerIds: new Set<string>(), network: "offline" as const };
  beforeEach(() => {
    session = {};
    sent = [];
    data = { library: ["a", "b"].map(value => {
      const id = `ai:${value.repeat(64)}`;
      return { track: { id, localAudioId: id, title: value, artist: "AI", tags: [] },
        liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0 };
    }), recommendations: [], settings: { ...defaultSettings }, player: { queue: [], queueIndex: -1, source: "library" } };
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async message => { sent.push(message); return { ok: true }; }) },
      storage: { session: { get: async () => session, set: async (patch: Record<string, unknown>) => Object.assign(session, patch) } },
      tabs: { create: vi.fn(), remove: vi.fn() } });
    player = createPlayerController({ getData: async () => structuredClone(data),
      save: async patch => { Object.assign(data, patch); }, changed: vi.fn(), ensureOffscreen: vi.fn(async () => {}) });
  });
  async function state(ended = false, position = 10, playing = !ended) {
    await player.handleLocal({ target: "background", type: "local-audio-event", generation: session.playerGeneration as number,
      id: data.player.queue[data.player.queueIndex].localAudioId!, event: "state", position, duration: 60, playing, ended });
  }
  it("パネルが開いていても offscreen だけで鳴らし、閉じても停止しない", async () => {
    const messages: { type: string; generation: number }[] = [];
    const panel = { postMessage(message: { type: string; generation: number }) {
      messages.push(message);
      if (message.type === "embed-stop") player.panelStopped(panel, message.generation);
    } } as unknown as chrome.runtime.Port;
    await player.panelReady(panel);
    await player.play("library");
    await state();
    await player.panelHidden(panel);
    expect(await player.view(viewOptions)).toMatchObject({ output: "local", playing: true });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(messages.some(message => message.type === "embed-load")).toBe(false);
    expect(sent.filter(message => message.cmd === "load")).toHaveLength(1);
  });
  it("一時停止・再生・シーク・音量・ミュートを同じ音声に送る", async () => {
    await player.play("library");
    await state();
    await player.command("toggle");
    expect(sent.at(-1)?.cmd).toBe("pause");
    await state(false, 10, false);
    await player.command("toggle");
    expect(sent.at(-1)?.cmd).toBe("play");
    await player.command("seek", 200);
    expect(sent.at(-1)).toMatchObject({ cmd: "seek", value: 60 });
    await player.command("volume", 35);
    expect(sent.at(-1)).toMatchObject({ cmd: "volume", value: 35 });
    await player.command("mute");
    expect(sent.at(-1)).toMatchObject({ cmd: "mute", value: 1 });
    expect(sent.filter(message => message.cmd === "load")).toHaveLength(1);
  });
  it("完走を一度記録して次へ進み、旧世代のイベントを破棄する", async () => {
    await player.play("library");
    const generation = session.playerGeneration as number;
    await state(true, 60);
    expect(data.library[0].plays).toBe(1);
    expect(data.player.queueIndex).toBe(1);
    await player.handleLocal({ target: "background", type: "local-audio-event", generation,
      id: data.library[0].track.id, event: "state", position: 60, duration: 60, playing: false, ended: true });
    expect(data.library[0].plays).toBe(1);
    expect(sent.at(-1)).toMatchObject({ cmd: "load", id: data.library[1].track.id });
    await state(true, 60);
    expect((await player.view(viewOptions)).playing).toBe(false);
  });
  it("次へとリセットで旧音声を止める", async () => {
    await player.play("library");
    await state();
    await player.command("next");
    expect(data.library[0].skips).toBe(1);
    expect(sent.slice(-2).map(message => message.cmd)).toEqual(["stop", "load"]);
    await player.reset();
    expect(sent.at(-1)?.cmd).toBe("stop");
  });
  it("曲切り替えの offscreen 待機中に変更した音量を新しい曲へ引き継ぐ", async () => {
    await player.play("library");
    let resume!: () => void;
    const ensureOffscreen = vi.fn(async () => {});
    player = createPlayerController({ getData: async () => structuredClone(data),
      save: async patch => { Object.assign(data, patch); }, changed: vi.fn(), ensureOffscreen });
    await player.play("library");
    ensureOffscreen.mockImplementationOnce(() => new Promise(resolve => { resume = resolve; }));
    const next = player.command("next");
    await vi.waitFor(() => expect(resume).toBeDefined());
    await player.command("volume", 25);
    await player.command("mute");
    resume();
    await next;
    expect(sent.at(-1)).toMatchObject({ cmd: "load", id: data.library[1].track.id, volume: 25, muted: true });
  });
  it("停止中に offscreen が閉じられても再作成して再開する", async () => {
    await player.play("library");
    await state(false, 10, false);
    vi.mocked(chrome.runtime.sendMessage).mockRejectedValueOnce(new Error("document closed"));
    await player.command("toggle");
    expect(sent.slice(-2)).toMatchObject([{ cmd: "load", position: 10, playing: true }, { cmd: "play" }]);
  });
  it("削除で該当する現在曲を止め、次の曲を選ぶ", async () => {
    await player.play("library");
    await state();
    await player.removeLocalTrack(data.library[0].track.id);
    expect(data.player.queue.map(track => track.id)).toEqual([data.library[1].track.id]);
    expect(sent.at(-1)).toMatchObject({ cmd: "load", id: data.library[1].track.id });
  });
  it("ライブラリから削除した曲がキューの最後なら音声を解放する", async () => {
    const { track } = data.library[0];
    await player.playLocalTrack(track);
    await state();
    await player.removeLocalTrack(track.id);
    expect(sent.at(-1)).toMatchObject({ cmd: "stop" });
    expect(data.player).toMatchObject({ queue: [], queueIndex: -1 });
    expect(await player.view(viewOptions)).toMatchObject({ playing: false, position: 0 });
  });
});
