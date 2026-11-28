import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData } from "../src/background/player";
import { defaultSettings } from "../src/shared/storage";
import type { RepeatMode } from "../src/shared/messages";

describe("各再生先のリピートと曲末タイマー", () => {
  let data: PlayerData;
  let session: Record<string, unknown>;
  let player: ReturnType<typeof createPlayerController>;
  let panel: chrome.runtime.Port;
  let onEnded: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  let tabUrl: string | undefined;
  let directPause: boolean;
  beforeEach(() => {
    session = {};
    tabUrl = undefined;
    directPause = true;
    data = { library: [0, 1].map(index => ({ track: { id: `yt:dummyVid00${index}`, youtubeId: `dummyVid00${index}`,
      title: `曲${index}`, artist: "ダミー", tags: [] }, liked: true, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0 })),
    recommendations: [], player: { queue: [], queueIndex: -1, source: "library" }, settings: { ...defaultSettings } };
    vi.stubGlobal("chrome", { storage: { session: { get: async () => session,
      set: async (patch: Record<string, unknown>) => Object.assign(session, patch) } },
    runtime: { sendMessage: vi.fn(async () => ({ ok: true })) },
    scripting: { executeScript: vi.fn(async () => [{ result: directPause }]) },
    tabs: { create: vi.fn(async () => ({ id: 7 })), get: vi.fn(async () => ({ id: 7, url: tabUrl })),
      update: vi.fn(async () => ({ id: 7 })), remove: vi.fn(async () => {}) } });
    onEnded = vi.fn(async () => false);
    player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
      changed: vi.fn(), onEnded });
    panel = { postMessage(message: { type: string; generation: number }) {
      if (message.type === "embed-stop") player.panelStopped(panel, message.generation);
    } } as chrome.runtime.Port;
  });
  async function prepare(output: string, mode: RepeatMode) {
    data.settings.repeat = mode;
    if (output === "local") data.library.forEach((entry, index) => {
      const id = `ai:${String(index).repeat(64)}`;
      entry.track = { ...entry.track, id, localAudioId: id, youtubeId: undefined } as typeof entry.track;
    });
    if (output === "embed") await player.panelReady(panel);
    await player.play("library", 1);
  }
  async function finish(output: string) {
    const track = data.player.queue[data.player.queueIndex];
    if (output === "local") return player.handleLocal({ target: "background", type: "local-audio-event",
      generation: session.playerGeneration as number, id: track.id, event: "state", position: 60, duration: 60, playing: false, ended: true });
    if (output === "embed") return player.handleEmbed(panel, session.playerGeneration as number,
      { type: "state", videoId: track.youtubeId!, currentTime: 60, duration: 60, paused: true, ended: true });
    return player.handleYoutube(7, { type: "yt-ended", videoId: track.youtubeId! });
  }
  for (const output of ["tab", "embed", "local"]) {
    it.each(["off", "all", "one"] as const)(`${output} の %s で最後の曲が終わる`, async mode => {
      await prepare(output, mode);
      const generation = session.playerGeneration;
      await finish(output);
      expect(data.library[1].plays).toBe(1);
      expect(data.player.queueIndex).toBe(mode === "all" ? 0 : 1);
      expect(session.playerGeneration === generation).toBe(mode === "off");
      expect((session.playback as { playing: boolean }).playing).toBe(false);
      if (mode !== "off") expect(session.playerWantsPlay).toBe(true);
    });
    it(`${output} の曲末タイマーがリピートより先に停止する`, async () => {
      await prepare(output, "one");
      onEnded.mockImplementation(async () => { await player.pause(); return true; });
      const generation = session.playerGeneration;
      await finish(output);
      expect(session.playerGeneration).toBe(generation);
      expect(session.playerWantsPlay).toBe(false);
    });
  }
  it("リピートとシャッフルを保存し、不正な値・コマンドを拒否する", async () => {
    await player.command("repeat");
    expect(data.settings.repeat).toBe("all");
    await player.command("repeat");
    expect(data.settings.repeat).toBe("one");
    await player.command("repeat");
    expect(data.settings.repeat).toBe("off");
    await player.command("shuffle");
    expect(data.settings.shuffled).toBe(true);
    await expect(player.command("repeat", 3)).rejects.toThrow();
    await expect(player.command("shuffle", 2)).rejects.toThrow();
    await expect(player.command("unknown" as "toggle")).rejects.toThrow();
    await expect(player.command("seek", NaN)).rejects.toThrow();
  });
  it("キューの追加と未再生の選択曲の削除では出力を開始しない", async () => {
    await player.queue({ type: "queue-add", tracks: data.library.map(entry => entry.track) });
    await player.queue({ type: "queue-remove", index: 0, revision: (await player.queue({ type: "queue-state" })).revision });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(data.player.queue[0].title).toBe("曲1");
    await player.command("toggle");
    expect(chrome.tabs.create).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining("dummyVid001") }));
  });
  it("パネルを先に開いてから追加したキューも最初の再生で読み込む", async () => {
    const post = vi.spyOn(panel, "postMessage");
    await player.panelReady(panel);
    await player.queue({ type: "queue-add", tracks: [data.library[0].track] });
    await player.command("toggle");
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "embed-load", videoId: "dummyVid000", playing: true }));
  });
  it.each([true, false])("Port のない所有 YouTube タブを停止する（直接停止成功 %s）", async paused => {
    await prepare("tab", "off");
    tabUrl = "https://www.youtube.com/watch?v=dummyVid001";
    directPause = paused;
    await player.pause();
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 7 } }));
    expect(chrome.tabs.remove).toHaveBeenCalledTimes(paused ? 0 : 1);
    expect(session.playerWantsPlay).toBe(false);
  });
  it("保存済みの期限切れタイマーがあればローカル復元時から一時停止する", async () => {
    await prepare("local", "off");
    session.playerWantsPlay = true;
    session.playerSleepTimer = { deadline: Date.now() - 1000 };
    const restored = createPlayerController({ getData: async () => structuredClone(data),
      save: async patch => { Object.assign(data, patch); }, changed: vi.fn() });
    vi.mocked(chrome.runtime.sendMessage).mockClear();
    await restored.initialize();
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ cmd: "load", playing: false }));
    expect(session.playerWantsPlay).toBe(false);
  });
  it("500曲より後のライブラリの曲も選択して再生できる", async () => {
    const entry = data.library[0];
    data.library = Array.from({ length: 700 }, (_, index) => ({ ...entry, track: { ...entry.track, title: `曲${index}` } }));
    await player.play("library", 650);
    expect(data.player.queue).toHaveLength(500);
    expect(data.player.queue[data.player.queueIndex].title).toBe("曲650");
  });
});
