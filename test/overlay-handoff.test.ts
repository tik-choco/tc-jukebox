import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData } from "../src/background/player";
import { defaultSettings } from "../src/shared/storage";

describe("visible overlay playback handoff", () => {
  const extensionId = "a".repeat(32);
  const options = { peers: {}, onlinePeerIds: new Set<string>(), network: "online" as const };
  let data: PlayerData;
  let session: Record<string, unknown>;
  let player: ReturnType<typeof createPlayerController>;
  let messages: Map<chrome.runtime.Port, Record<string, unknown>[]>;
  let acknowledge: boolean;

  function port(id: number, frame = false, windowId = 1) {
    const key = player.overlayState(id)?.key ?? "unused";
    const result = { name: frame ? `overlay-frame:${key}` : "overlay",
      sender: { id: extensionId, tab: { id, windowId }, frameId: frame ? 1 : 0,
        url: frame ? `chrome-extension://${extensionId}/embed-frame.html#${key}` : "https://example.test/" },
      disconnect: vi.fn(), postMessage(message: Record<string, unknown>) {
        messages.get(result)!.push(message);
        if (message.type === "embed-stop" && acknowledge) player.overlayFrameStopped(result, message.generation as number);
      },
    } as unknown as chrome.runtime.Port;
    messages.set(result, []);
    return result;
  }
  async function start() {
    const document = port(10);
    await player.overlayConnected(document);
    await player.overlayVisibility(document, true);
    await player.overlaySelect(10);
    const frame = port(10, true);
    await player.overlayFrameReady(frame);
    await player.handleEmbed(frame, session.playerGeneration as number, {
      type: "state", videoId: "dummyVid001", currentTime: 37, duration: 100, paused: false, ended: false,
    });
    return { document, frame };
  }
  async function destination(id = 11, windowId = 1) {
    const document = port(id, false, windowId);
    await player.overlayConnected(document);
    return document;
  }
  beforeEach(() => {
    vi.useFakeTimers();
    session = {}; messages = new Map(); acknowledge = true;
    data = { library: [{ track: { id: "yt:dummyVid001", title: "テスト", artist: "テスト", youtubeId: "dummyVid001", tags: [] },
      liked: true, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0 }], recommendations: [],
      settings: { ...defaultSettings, shareByDefault: false, inPagePlayback: "on", openPlayerInForeground: false },
      player: { queue: [], queueIndex: -1, source: "mix" } };
    vi.stubGlobal("chrome", { runtime: { id: extensionId, getURL: (path: string) => `chrome-extension://${extensionId}/${path}` },
      storage: { session: { get: vi.fn(async () => session), set: vi.fn(async patch => Object.assign(session, patch)) } },
      tabs: { get: vi.fn(async () => ({ id: 10 })), create: vi.fn(async () => ({ id: 7 })), remove: vi.fn() } });
    player = createPlayerController({ getData: async () => structuredClone(data),
      save: async patch => { Object.assign(data, patch); }, changed: vi.fn() });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("pauses the hidden owner, waits for teardown, then transfers the saved position", async () => {
    const { document, frame } = await start();
    const nextDocument = await destination();
    await player.overlayVisibility(document, false);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ type: "embed-command", cmd: "pause" });
    acknowledge = false;
    const transfer = player.overlayVisibility(nextDocument, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ type: "embed-stop" });
    expect(player.overlayState(11)).toBeUndefined();
    player.overlayFrameStopped(frame, messages.get(frame)!.at(-1)!.generation as number);
    await transfer;
    const nextFrame = port(11, true);
    expect(await player.overlayFrameReady(nextFrame)).toBe(true);
    expect(messages.get(nextFrame)?.at(-1)).toMatchObject({ type: "embed-load", position: 37, playing: true });
    expect(frame.disconnect).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(messages.get(frame)?.at(-1)?.type).toBe("embed-stop");
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
  it.each(["minimized", "page without overlay"])("resumes the original after 1.5 seconds for %s", async () => {
    const { document, frame } = await start();
    await player.overlayVisibility(document, false);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "pause" });
    await vi.advanceTimersByTimeAsync(1);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "play", allowHidden: true });
    expect(player.overlayState(10)).toBeDefined();
    expect(session.playerWantsPlay).toBe(true);
    const nextDocument = await destination();
    await player.overlayVisibility(nextDocument, true);
    expect(player.overlayState(11)).toBeDefined();
    expect(frame.disconnect).toHaveBeenCalledOnce();
  });
  it("handles the destination visible report arriving before the owner hidden report", async () => {
    const { document, frame } = await start();
    const nextDocument = await destination();
    await player.overlayVisibility(nextDocument, true);
    await player.overlayVisibility(document, false);
    expect(player.overlayState(11)).toBeDefined();
    expect(frame.disconnect).toHaveBeenCalledOnce();
  });
  it("ignores another window, ineligible pages, and replaced document ports", async () => {
    const { document, frame } = await start();
    await player.overlayVisibility(document, false);
    await player.overlayVisibility(await destination(11, 2), true);
    const excluded = await destination(12);
    await player.overlayVisibility(excluded, true, false);
    const stale = await destination(13);
    await destination(13);
    await player.overlayVisibility(stale, true);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(player.overlayState(10)).toBeDefined();
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "play", allowHidden: true });
  });
  it("cancels delayed resume when the user pauses", async () => {
    const { document, frame } = await start();
    await player.overlayVisibility(document, false);
    await player.overlayPause(10);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "pause" });
    expect((await player.view(options)).playing).toBe(false);
  });
  it("retains playback intent after the pause state and resumes when its tab returns", async () => {
    const { document, frame } = await start();
    await player.overlayVisibility(document, false);
    await player.handleEmbed(frame, session.playerGeneration as number, {
      type: "state", videoId: "dummyVid001", currentTime: 38, duration: 100, paused: true, ended: false,
    });
    expect(session.playerWantsPlay).toBe(true);
    await player.overlayVisibility(document, true);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "play" });
    await player.overlayVisibility(await destination(), true);
    expect(player.overlayState(10)).toBeDefined();
    expect(frame.disconnect).not.toHaveBeenCalled();
  });
  it("grants fallback playback when the original frame connects after the deadline", async () => {
    const document = await destination(10);
    await player.overlayVisibility(document, true);
    await player.overlaySelect(10);
    await player.overlayVisibility(document, false);
    await vi.advanceTimersByTimeAsync(1_500);
    const frame = port(10, true);
    expect(await player.overlayFrameReady(frame)).toBe(true);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "play", allowHidden: true });
  });
  it.each(["next command", "natural completion"])("retains hidden continuation across %s", async trigger => {
    const { document, frame } = await start();
    data.player.queue.push({ ...data.player.queue[0], id: "yt:dummyVid002", youtubeId: "dummyVid002" });
    await player.overlayVisibility(document, false);
    await vi.advanceTimersByTimeAsync(1_500);
    if (trigger === "next command") await player.command("next");
    else await player.handleEmbed(frame, session.playerGeneration as number, {
      type: "state", videoId: "dummyVid001", currentTime: 100, duration: 100, paused: true, ended: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(messages.get(frame)?.filter(message => message.type === "embed-load").at(-1))
      .toMatchObject({ videoId: "dummyVid002", playing: true });
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "play", allowHidden: true });
    expect(data.player.queueIndex).toBe(1);
    await player.overlayVisibility(await destination(), true);
    expect(player.overlayState(11)).toBeDefined();
    expect(frame.disconnect).toHaveBeenCalledOnce();
  });
  it("toggle during the hidden grace period pauses instead of requesting another play", async () => {
    const { document, frame } = await start();
    await player.overlayVisibility(document, false);
    await player.command("toggle");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "pause" });
    expect(session.playerWantsPlay).toBe(false);
    await player.command("toggle");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(messages.get(frame)?.at(-1)).toMatchObject({ cmd: "play", allowHidden: true });
    expect(session.playerWantsPlay).toBe(true);
  });
});
