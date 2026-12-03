// @vitest-environment happy-dom
import { stubIframeWindows } from "./iframe-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData, type PlayerDependencies } from "../src/background/player";
import { createPanelEmbed } from "../src/panel/embed";
import type { PanelOutbound } from "../src/shared/messages";
import { defaultSettings } from "../src/shared/storage";
import { EMBED_ORIGIN, type EmbedEvent } from "../src/shared/yt-embed";

describe("再生先の切り替え", () => {
  let data: PlayerData;
  let session: Record<string, unknown>;
  let controller: ReturnType<typeof createPlayerController>;
  let panel: chrome.runtime.Port;
  let messages: Record<string, unknown>[];
  let acknowledge: boolean;
  let resolveVideo: ReturnType<typeof vi.fn<NonNullable<PlayerDependencies["resolveVideo"]>>>;
  const options = { peers: {}, onlinePeerIds: new Set<string>(), network: "online" as const };
  beforeEach(() => {
    session = {};
    acknowledge = true;
    messages = [];
    data = {
      library: ["dummyVid001", "dummyVid002"].map(youtubeId => ({
        track: { id: `yt:${youtubeId}`, title: youtubeId, artist: "ダミー", youtubeId, tags: [] },
        liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0,
      })),
      recommendations: [], settings: { ...defaultSettings, shareByDefault: false },
      player: { queue: [], queueIndex: -1, source: "mix" },
    };
    vi.stubGlobal("chrome", {
      storage: { session: { get: vi.fn(async () => session), set: vi.fn(async patch => Object.assign(session, patch)) } },
      tabs: {
        create: vi.fn(async () => ({ id: 7 })), update: vi.fn(async () => ({ id: 7 })),
        get: vi.fn(async () => ({ id: 7 })), remove: vi.fn(async () => {}),
      },
    });
    resolveVideo = vi.fn<NonNullable<PlayerDependencies["resolveVideo"]>>(async () => undefined);
    controller = createPlayerController({
      getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
      changed: vi.fn(), resolveVideo,
    });
    panel = { postMessage(message: Record<string, unknown>) {
      messages.push(message);
      if (message.type === "embed-stop" && acknowledge) controller.panelStopped(panel, message.generation as number);
    } } as unknown as chrome.runtime.Port;
  });
  function event(event: EmbedEvent) {
    return controller.handleEmbed(panel, session.playerGeneration as number, event);
  }
  function state(videoId = "dummyVid001", position = 12): EmbedEvent {
    return { type: "state", videoId, currentTime: position, duration: 100, paused: false, ended: false };
  }
  it("keeps the selected song on lookup timeout and retries it with a pasted link", async () => {
    vi.useFakeTimers();
    try {
      const original = { ...data.library[0].track, id: "sp:fixture", youtubeId: undefined };
      data.library[0].track = original;
      await controller.panelReady(panel);
      await controller.play("library");
      expect(resolveVideo).toHaveBeenCalledWith(original);
      expect(await controller.view(options)).toMatchObject({ preparing: true });

      await vi.advanceTimersByTimeAsync(10_000);
      expect(await controller.view(options)).toMatchObject({
        current: { track: original }, queueIndex: 0, queueLength: 2, preparing: false, videoLookupFailed: true,
      });
      await expect(controller.retryWithYouTubeLink(original.id, "https://example.com/video"))
        .resolves.toEqual({ ok: false, error: "有効な YouTube 動画のリンクを入力してください。" });
      expect(data.library[0].track).toEqual(original);
      await expect(controller.retryWithYouTubeLink(data.library[1].track.id, "https://youtu.be/dummyVid003"))
        .resolves.toEqual({ ok: false, error: "選択中の曲が変わりました。" });

      await controller.retryWithYouTubeLink(original.id, "https://youtu.be/dummyVid003");
      const updated = { ...original, youtubeId: "dummyVid003" };
      expect(data.library.map(entry => entry.track)).toEqual([updated, data.player.queue[1]]);
      expect(data.player.queue).toHaveLength(2);
      expect(data.player.queue[0]).toEqual(updated);
      expect(await controller.view(options)).toMatchObject({ queueIndex: 0, videoLookupFailed: false });
      expect(messages.filter(item => item.type === "embed-load")).toEqual([
        expect.objectContaining({ videoId: "dummyVid003", playing: true }),
      ]);
      expect(resolveVideo).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("パネルが開いていればタブを作らず同じ出力に曲切り替えを送る", async () => {
    await controller.panelReady(panel);
    await controller.play("library");
    await event(state());
    await controller.command("next");
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(messages.filter(item => item.type === "embed-load").map(item => item.videoId)).toEqual(["dummyVid001", "dummyVid002"]);
    expect(messages.some(item => item.type === "embed-stop")).toBe(false);
    expect(data.library[0].skips).toBe(1);
  });
  it("最後の曲を削除すると iframe を破棄し、停止応答後に空キューを保存する", async () => {
    const iframeSrc = vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(() => {});

    stubIframeWindows();
    vi.stubGlobal("location", { origin: `chrome-extension://${"a".repeat(32)}` });
    const container = document.body.appendChild(document.createElement("div"));
    const player = createPanelEmbed(container, () => {});
    const post = vi.spyOn(panel, "postMessage").mockImplementation((message: PanelOutbound) => {
      messages.push(message);
      if (message.type === "embed-load") {
        player.load(message.generation, message.videoId, message.position, message.playing, message.volume, message.muted);
      }
    });
    try {
      data.library.splice(1);
      await controller.panelReady(panel);
      await controller.play("library");
      const frame = container.querySelector("iframe")!;
      vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
      await event(state());
      const generation = session.playerGeneration as number;
      const { revision } = await controller.queue({ type: "queue-state" });
      const removing = controller.queue({ type: "queue-remove", index: 0, revision });
      await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "embed-stop", generation: generation + 1 }));
      expect(await controller.view(options)).toMatchObject({ queueLength: 1, playing: true });
      expect(session.playerGeneration).toBe(generation);
      expect(container.querySelector("iframe")).not.toBeNull();

      player.stop();
      controller.panelStopped(panel, generation + 1);
      expect(await removing).toMatchObject({ queue: [], queueIndex: -1 });
      expect(container.querySelector("iframe")).toBeNull();
      await controller.handleEmbed(panel, generation, state());
      expect(await controller.view(options)).toMatchObject({ queueLength: 0, playing: false, position: 0 });
    } finally {
      player.dispose();
      post.mockRestore();
      iframeSrc.mockRestore();
      container.remove();
      vi.unstubAllGlobals();
    }
  });
  it("現在曲のないキューの消去でも読み込み済みの埋め込みを停止する", async () => {
    await controller.panelReady(panel);
    await controller.play("library");
    await event(state());
    data.player.queueIndex = -1;
    const { revision } = await controller.queue({ type: "queue-state" });
    await expect(controller.queue({ type: "queue-clear", revision })).resolves.toMatchObject({ queue: [], queueIndex: -1 });
    expect(messages.at(-1)).toMatchObject({ type: "embed-stop" });
    expect(await controller.view(options)).toMatchObject({ queueLength: 0, playing: false });
  });
  it("埋め込みの古い音量報告で設定を戻さず、曲と再生先に TC の設定を引き継ぐ", async () => {
    data.settings.volume = 80;
    await controller.panelReady(panel);
    await controller.play("library");
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", volume: 80 });
    const originalGeneration = session.playerGeneration as number;
    await controller.command("volume", 30);
    expect(messages.at(-1)).toMatchObject({ type: "embed-command", cmd: "volume", value: 30 });
    await controller.command("mute");
    expect(messages.at(-1)).toMatchObject({ type: "embed-command", cmd: "mute", value: 1 });
    const count = messages.length;
    await event({ type: "volume", volume: 80, muted: false });
    expect(messages).toHaveLength(count + 2);
    expect(messages.slice(-2)).toMatchObject([{ cmd: "volume", value: 30 }, { cmd: "mute", value: 1 }]);
    expect(await controller.view(options)).toMatchObject({ volume: 30, muted: true });
    expect(data.settings.volume).toBe(30);
    await event({ type: "volume", volume: 30, muted: true });
    expect(messages).toHaveLength(count + 2);
    expect(await controller.view(options)).toMatchObject({ volume: 30, muted: true });
    expect(data.settings.volume).toBe(30);
    await controller.command("next");
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", videoId: "dummyVid002", volume: 30, muted: true });
    await controller.handleEmbed(panel, originalGeneration, { type: "volume", volume: 100, muted: true });
    await event({ type: "error", code: 150 });
    const postMessage = vi.fn();
    await controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    expect(postMessage).toHaveBeenNthCalledWith(1, { type: "yt-cmd", cmd: "audio", volume: 30, muted: true });
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: "yt-cmd", cmd: "play" });
    await controller.command("mute");
    expect(postMessage).toHaveBeenLastCalledWith({ type: "yt-cmd", cmd: "audio", volume: 30, muted: false });
  });
  it("曲切り替え直後の旧動画エラーで新しい曲をタブへ移さない", async () => {
    const iframeSrc = vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(() => {});

    stubIframeWindows();
    vi.stubGlobal("location", { origin: `chrome-extension://${"a".repeat(32)}` });
    const container = document.body.appendChild(document.createElement("div"));
    const events: Promise<void>[] = [];
    const player = createPanelEmbed(container, (generation, event) => {
      events.push(controller.handleEmbed(panel, generation, event));
    });
    vi.spyOn(panel, "postMessage").mockImplementation((message: PanelOutbound) => {
      if (message.type === "embed-load") {
        player.load(message.generation, message.videoId, message.position, message.playing, message.volume, message.muted);
      } else if (message.type === "embed-stop") {
        player.stop();
        controller.panelStopped(panel, message.generation);
      }
    });
    try {
      await controller.panelReady(panel);
      await controller.play("library");
      const frame = container.querySelector("iframe")!;
      vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
      const receive = (event: string, info?: unknown) => window.dispatchEvent(new MessageEvent("message", {
        data: { event, info }, origin: EMBED_ORIGIN, source: frame.contentWindow,
      }));
      receive("onReady");
      receive("infoDelivery", { videoData: { video_id: "dummyVid001" }, playerState: 1 });
      await Promise.all(events);
      await controller.command("next");
      receive("onError", 150);
      receive("infoDelivery", { videoData: { video_id: "dummyVid002" }, playerState: 1 });
      await Promise.all(events);
      expect(chrome.tabs.create).not.toHaveBeenCalled();
      expect(await controller.view(options)).toMatchObject({ output: "embed", queueIndex: 1, playing: true });
      expect(container.querySelector("iframe")).toBe(frame);
    } finally {
      player.dispose();
      iframeSrc.mockRestore();
      container.remove();
      vi.unstubAllGlobals();
    }
  });
  it("タブをアンロードした後でパネルを読み込み、位置を引き継ぐ", async () => {
    await controller.play("library");
    await controller.handleYoutube(7, { ...state() as Extract<EmbedEvent, { type: "state" }>, type: "yt-state", meta: { title: "", channel: "", keywords: [] } });
    await controller.panelReady(panel);
    expect(chrome.tabs.remove).toHaveBeenLastCalledWith(7);
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", position: 12, playing: true });
    expect(controller.tabId).toBeUndefined();
    expect((await controller.view(options)).output).toBe("embed");
  });
  it("タブを閉じられなければ埋め込みの開始を中断する", async () => {
    await controller.play("library");
    vi.mocked(chrome.tabs.remove).mockRejectedValueOnce(new Error("タブを閉じられません"));
    await expect(controller.panelReady(panel)).rejects.toThrow("停止を確認できませんでした");
    expect(messages.some(item => item.type === "embed-load")).toBe(false);
  });
  it.each([101, 150, 152, 153])("埋め込みエラー %s は停止確認後にタブへ戻す", async code => {
    await controller.panelReady(panel);
    await controller.play("library");
    await event(state());
    acknowledge = false;
    const fallback = event({ type: "error", code });
    await vi.waitFor(() => expect(messages.at(-1)?.type).toBe("embed-stop"));
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    controller.panelStopped(panel, messages.at(-1)!.generation as number);
    await fallback;
    expect(chrome.tabs.create).toHaveBeenCalledOnce();
    expect((await controller.view(options)).output).toBe("tab");
    expect(data.library[0].skips).toBe(0);
    expect(data.library[0].plays).toBe(0);
  });
  it("パネルを閉じると停止しキューと位置を保存、古いイベントを無視する", async () => {
    await controller.panelReady(panel);
    await controller.play("library");
    await event(state());
    const token = session.playerGeneration as number;
    await controller.panelHidden(panel);
    await controller.handleEmbed(panel, token, { ...state() as Extract<EmbedEvent, { type: "state" }>, ended: true });
    expect(await controller.view(options)).toMatchObject({ playing: false, position: 12, queueIndex: 0 });
    expect(data.library[0].plays).toBe(0);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    await controller.panelReady(panel);
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", position: 12, playing: false });
  });
  it("フォールバック中にパネルを閉じると視聴タブも停止し、位置を復元する", async () => {
    await controller.panelReady(panel);
    await controller.play("library");
    await event({ type: "error", code: 150 });
    await controller.handleYoutube(7, { ...state() as Extract<EmbedEvent, { type: "state" }>, type: "yt-state", meta: { title: "", channel: "", keywords: [] } });
    await controller.panelHidden(panel);
    expect(chrome.tabs.remove).toHaveBeenCalledWith(7);
    expect(controller.tabId).toBeUndefined();
    await controller.initialize();
    expect(await controller.view(options)).toMatchObject({ playing: false, position: 12 });
  });
  it("停止応答が来なければタブの開始を中断する", async () => {
    vi.useFakeTimers();
    try {
      await controller.panelReady(panel);
      await controller.play("library");
      acknowledge = false;
      const fallback = event({ type: "error", code: 150 });
      const rejected = expect(fallback).rejects.toThrow("停止を確認できませんでした");
      await vi.advanceTimersByTimeAsync(3_001);
      await rejected;
      expect(chrome.tabs.create).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("サービスワーカー再起動後の埋め込みは保存位置で一時停止して復元する", async () => {
    await controller.panelReady(panel);
    await controller.play("library");
    await event(state());
    controller = createPlayerController({
      getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn(),
    });
    await controller.initialize();
    expect(await controller.view(options)).toMatchObject({ output: "embed", playing: false, position: 12 });
    await controller.panelReady(panel);
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", position: 12, playing: false });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("開始待ちの一時停止通知では埋め込みの自動再生タイマーをリセットしない", async () => {
    await controller.panelReady(panel);
    await controller.play("library");
    const count = messages.length;
    await event({ ...state() as Extract<EmbedEvent, { type: "state" }>, paused: true });
    expect(messages).toHaveLength(count);
    expect(session.playerWantsPlay).toBe(true);
    await event({ type: "blocked" });
    expect(session.playerWantsPlay).toBe(false);
  });
  it("検索で解決した曲を保存してから埋め込み、解決できなければタブ検索する", async () => {
    delete data.library[0].track.youtubeId;
    resolveVideo.mockResolvedValueOnce("dummyVid003");
    await controller.panelReady(panel);
    await controller.play("library");
    expect(data.library[0].track.youtubeId).toBe("dummyVid003");
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", videoId: "dummyVid003" });
    delete data.library[0].track.youtubeId;
    await controller.play("library");
    expect(chrome.tabs.create).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining("tcjb=resolve") }));
  });
  it("動画解決中に変更した TC の音量を埋め込みの読み込みに使う", async () => {
    delete data.library[0].track.youtubeId;
    let finish!: (value: string) => void;
    resolveVideo.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await controller.panelReady(panel);
    const pending = controller.play("library");
    await vi.waitFor(() => expect(resolveVideo).toHaveBeenCalledOnce());
    await controller.command("volume", 25);
    await controller.command("mute");
    finish("dummyVid003");
    await pending;
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", volume: 25, muted: true });
  });
  it("完走を一度記録し、選択・いいね・シーク・自動再生拒否を共通状態へ反映する", async () => {
    await controller.panelReady(panel);
    await controller.play("library", 1);
    await controller.command("like");
    expect(data.library[1].liked).toBe(true);
    await event({ type: "blocked" });
    expect((await controller.view(options)).needsGesture).toBe(true);
    await controller.command("toggle");
    await controller.command("seek", 30);
    expect(messages.at(-1)).toMatchObject({ type: "embed-command", cmd: "seek", value: 30 });
    const ended: EmbedEvent = { type: "state", videoId: "dummyVid002", currentTime: 100, duration: 100, paused: true, ended: true };
    await event(ended);
    await event(ended);
    expect(data.library[1].plays).toBe(1);
    await controller.command("select", 0);
    expect(data.player.queueIndex).toBe(0);
    expect(messages.at(-1)).toMatchObject({ type: "embed-load", videoId: "dummyVid001" });
  });
});
