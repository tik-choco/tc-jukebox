import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData } from "../src/background/player";
import type { EmbedEvent } from "../src/shared/yt-embed";
import { defaultSettings } from "../src/shared/storage";

describe("ページ内の再生先", () => {
  let data: PlayerData;
  let session: Record<string, unknown>;
  let player: ReturnType<typeof createPlayerController>;
  let messages: Map<chrome.runtime.Port, Record<string, unknown>[]>;
  let acknowledge: boolean;
  const extensionId = "a".repeat(32);
  const options = { peers: {}, onlinePeerIds: new Set<string>(), network: "online" as const };
  function controller() {
    return createPlayerController({ getData: async () => structuredClone(data),
      save: async patch => { Object.assign(data, patch); }, changed: vi.fn() });
  }
  function port(id: number, frame = false): chrome.runtime.Port {
    const key = player.overlayState(id)?.key ?? "unused";
    const result = { name: frame ? `overlay-frame:${key}` : "overlay",
      sender: { id: extensionId, tab: { id }, frameId: frame ? 1 : 0,
        url: frame ? `chrome-extension://${extensionId}/embed-frame.html#${key}` : "https://example.test/" },
      disconnect: vi.fn(), postMessage(message: Record<string, unknown>) {
        messages.get(result)!.push(message);
        if (message.type === "embed-stop" && acknowledge) player.overlayFrameStopped(result, message.generation as number);
      },
    } as unknown as chrome.runtime.Port;
    messages.set(result, []);
    return result;
  }
  function state(position = 37): EmbedEvent {
    return { type: "state", videoId: "dummyVid001", currentTime: position, duration: 100, paused: false, ended: false };
  }
  async function start(id = 10) {
    const document = port(id);
    await player.overlayConnected(document);
    await player.overlaySelect(id);
    const frame = port(id, true);
    expect(await player.overlayFrameReady(frame)).toBe(true);
    await player.handleEmbed(frame, session.playerGeneration as number, state());
    return { document, frame };
  }
  beforeEach(() => {
    session = {}; messages = new Map(); acknowledge = true;
    data = { library: [{ track: { id: "yt:dummyVid001", title: "テスト", artist: "テスト", youtubeId: "dummyVid001", tags: [] },
      liked: true, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0 }], recommendations: [],
      settings: { ...defaultSettings, shareByDefault: false, openPlayerInForeground: false, inPagePlayback: "on" },
      player: { queue: [], queueIndex: -1, source: "mix" } };
    vi.stubGlobal("chrome", { runtime: { id: extensionId, getURL: (path: string) => `chrome-extension://${extensionId}/${path}` },
      storage: { session: { get: vi.fn(async () => session), set: vi.fn(async patch => Object.assign(session, patch)) } },
      tabs: { get: vi.fn(async () => ({ id: 10 })), create: vi.fn(async () => ({ id: 7 })), remove: vi.fn() } });
    player = controller();
  });
  it("選択したタブのフレームだけで開始する", async () => {
    const { frame } = await start();
    expect(await player.view(options)).toMatchObject({ output: "overlay", playing: true, position: 37 });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(messages.get(frame)?.[0]).toMatchObject({ type: "embed-load", position: 0, playing: true });
    expect(player.overlayState(11)).toBeUndefined();
  });
  it("停止の応答後に他のタブへ位置を引き継ぐ", async () => {
    const { frame } = await start();
    await player.command("volume", 25);
    await player.command("mute");
    expect(messages.get(frame)?.at(-1)).toMatchObject({ type: "embed-command", cmd: "mute", value: 1 });
    await player.overlayConnected(port(11));
    acknowledge = false;
    const transfer = player.overlaySelect(11);
    await vi.waitFor(() => expect(messages.get(frame)?.at(-1)?.type).toBe("embed-stop"));
    expect(player.overlayState(11)).toBeUndefined();
    player.overlayFrameStopped(frame, messages.get(frame)!.at(-1)!.generation as number);
    await transfer;
    const next = port(11, true);
    await player.overlayFrameReady(next);
    expect(messages.get(next)?.[0]).toMatchObject({ type: "embed-load", position: 37, playing: true, volume: 25, muted: true });
    expect(frame.disconnect).toHaveBeenCalledOnce();
    expect(await player.overlayFrameReady(frame)).toBe(false);
  });
  it("ページ移動後の新しいフレームで再開し古い通知を拒否する", async () => {
    const { document, frame } = await start();
    const oldGeneration = session.playerGeneration as number;
    const oldKey = player.overlayState(10)!.key;
    await player.overlayDisconnected(document);
    await player.overlayConnected(port(10));
    expect(player.overlayState(10)!.key).not.toBe(oldKey);
    const next = port(10, true);
    await player.overlayFrameReady(next);
    expect(messages.get(next)?.[0]).toMatchObject({ position: 37, playing: true });
    await player.handleEmbed(frame, oldGeneration, state(90));
    expect((await player.view(options)).position).toBe(37);
    await player.handleEmbed(next, session.playerGeneration as number, { type: "blocked" });
    expect(await player.view(options)).toMatchObject({ needsGesture: true, playing: false });
  });
  it("前のページの切断通知より先に新しいページが接続しても再生先は一つ", async () => {
    const { document, frame } = await start();
    const oldKey = player.overlayState(10)!.key;
    const replacement = port(10);
    await player.overlayConnected(replacement);
    await player.overlayDisconnected(document);
    expect(frame.disconnect).toHaveBeenCalledOnce();
    expect(player.overlayState(10, document)).toBeUndefined();
    expect(player.overlayState(10, replacement)?.key).not.toBe(oldKey);
    const next = port(10, true);
    expect(await player.overlayFrameReady(next)).toBe(true);
    expect(messages.get(next)?.[0]).toMatchObject({ position: 37, playing: true });
  });
  it("サービスワーカー再起動後も選択タブと位置を復元する", async () => {
    await start();
    player = controller();
    await player.initialize();
    await player.overlayConnected(port(10));
    const next = port(10, true);
    await player.overlayFrameReady(next);
    expect(messages.get(next)?.[0]).toMatchObject({ position: 37, playing: true });
  });
  it("復元前に再生中のタブが閉じられても再生位置を保持する", async () => {
    await start();
    vi.mocked(chrome.tabs.get).mockRejectedValue(new Error("closed"));
    player = controller();
    await player.initialize();
    expect(await player.view(options)).toMatchObject({ output: "tab", playing: false, position: 37 });
    expect(player.overlayState(10)).toBeUndefined();
  });
  it.each(["tab", "close"])("%s による終了は停止して位置を保存する", async reason => {
    const { frame } = await start();
    if (reason === "tab") await player.tabRemoved(10);
    else await player.overlayClose(10);
    expect(frame.disconnect).toHaveBeenCalledOnce();
    expect(await player.view(options)).toMatchObject({ playing: false, position: 37 });
    expect(session.playerWantsPlay).toBe(false);
    expect(player.overlayState(10)).toBeUndefined();
  });
  it("サイドパネルの開始でページ内再生を停止する", async () => {
    const { frame } = await start();
    const panelMessages: Record<string, unknown>[] = [];
    const panel = { postMessage: (message: Record<string, unknown>) => panelMessages.push(message) } as unknown as chrome.runtime.Port;
    await player.panelReady(panel);
    expect(frame.disconnect).toHaveBeenCalledOnce();
    expect(panelMessages.at(-1)).toMatchObject({ type: "embed-load", position: 37, playing: true });
    await player.overlaySelect(11);
    expect((await player.view(options)).output).toBe("embed");
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("CSP 失敗は停止しサイドパネルへの再開位置を保持する", async () => {
    await start();
    const key = player.overlayState(10)!.key;
    await player.overlayUnavailable(10, key);
    expect(player.overlayState(10)).toMatchObject({ error: true, wantsPlay: true });
    expect(await player.view(options)).toMatchObject({ playing: false, position: 37 });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("埋め込み不可の動画はフレーム停止後に YouTube タブへ移す", async () => {
    const { frame } = await start();
    await player.handleEmbed(frame, session.playerGeneration as number, { type: "error", code: 150 });
    expect(frame.disconnect).toHaveBeenCalledOnce();
    expect(chrome.tabs.create).toHaveBeenCalledOnce();
    expect((await player.view(options)).output).toBe("tab");
    expect(player.overlayState(10)).toBeUndefined();
  });
  it("ページ内再生の一時停止後も同じフレームで再開できる", async () => {
    const { frame } = await start();
    await player.overlayPause(10);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ type: "embed-command", cmd: "pause" });
    expect(player.overlayState(10)?.wantsPlay).toBe(false);
    await player.command("toggle");
    expect(messages.get(frame)?.at(-1)).toMatchObject({ type: "embed-command", cmd: "play" });
    expect(player.overlayState(10)?.wantsPlay).toBe(true);
  });
  it("別タブ・別フレーム・偽 URL の送信者を拒否する", async () => {
    await player.overlayConnected(port(10));
    await player.overlaySelect(10);
    const wrongTab = port(11, true);
    expect(await player.overlayFrameReady(wrongTab)).toBe(false);
    const wrongUrl = port(10, true);
    wrongUrl.sender!.url = "https://example.test/embed-frame.html";
    expect(await player.overlayFrameReady(wrongUrl)).toBe(false);
    const top = port(10, true);
    top.sender!.frameId = 0;
    expect(await player.overlayFrameReady(top)).toBe(false);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
});
