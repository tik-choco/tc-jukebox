import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData } from "../src/background/player";
import type { YoutubeState } from "../src/shared/messages";
import { defaultSettings } from "../src/shared/storage";

const videoIds = ["dummyVid001", "dummyVid002"];
const source = { id: 11, windowId: 2 };
const playerId = 12;
const viewOptions = { peers: {}, onlinePeerIds: new Set<string>(), network: "offline" as const };

function videoState(playing: boolean, index = 0): YoutubeState {
  return {
    type: "yt-state", videoId: videoIds[index], playing, paused: false, ended: false,
    currentTime: playing ? 2 : 0, duration: 100, meta: { title: "", channel: "", keywords: [] },
  };
}

function fixture() {
  let activeId = source.id;
  let nextId = playerId;
  let focusResult: Promise<{ id: number; windowId: number }> | undefined;
  const existing = new Set([source.id]);
  const session: Record<string, unknown> = {};
  const create = vi.fn(async (_properties: chrome.tabs.CreateProperties) => {
    const id = nextId++;
    existing.add(id);
    return { id };
  });
  const update = vi.fn(async (id: number, properties: chrome.tabs.UpdateProperties) => {
    if (!existing.has(id)) throw Error("missing");
    if (properties.active) activeId = id;
    if (properties.active && id === playerId && focusResult) return focusResult;
    return { id, windowId: source.windowId };
  });
  vi.stubGlobal("chrome", {
    storage: { session: {
      get: vi.fn(async () => structuredClone(session)),
      set: vi.fn(async (patch: object) => { Object.assign(session, structuredClone(patch)); }),
    } },
    tabs: {
      create, update,
      get: vi.fn(async (id: number) => {
        if (!existing.has(id)) throw Error("missing");
        return { id, active: activeId === id, windowId: source.windowId };
      }),
    },
    windows: { update: vi.fn(async () => {}) },
  });
  const data: PlayerData = {
    library: videoIds.map(youtubeId => ({
      track: { id: youtubeId, youtubeId, title: youtubeId, artist: "Fixture", tags: [] },
      addedAt: 0, disliked: false, liked: true, plays: 0, shared: false, skips: 0,
    })),
    player: { queue: [], queueIndex: -1, source: "mix" },
    recommendations: [],
    settings: { ...defaultSettings },
  };
  const createController = () => createPlayerController({
    getData: async () => structuredClone(data),
    save: async patch => { Object.assign(data, patch); },
    changed: vi.fn(),
  });
  let controller = createController();
  return {
    get controller() { return controller; },
    create, update, session, view: () => controller.view(viewOptions),
    holdFocusUpdate() { focusResult = new Promise(() => {}); },
    async restart(elapsed = 0) {
      const restartedAt = Date.now() + elapsed;
      vi.clearAllTimers();
      vi.setSystemTime(restartedAt);
      controller = createController();
      await controller.initialize();
    },
    async replace(removedId: number, addedId: number) {
      existing.delete(removedId);
      existing.add(addedId);
      if (activeId === removedId) activeId = addedId;
      await controller.tabReplaced(removedId, addedId);
    },
    async activate(id: number, windowId = source.windowId) {
      activeId = id;
      await controller.tabActivated({ tabId: id, windowId });
    },
    activations: () => update.mock.calls.filter(([, properties]) => properties.active === true).map(([id]) => id),
  };
}

describe("背面 YouTube タブの再生開始", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("未開始なら 2.5 秒後に前面に出し、実際の再生開始で元のタブに戻す", async () => {
    const { controller, create, activations, view } = fixture();
    await controller.start(source);
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ active: false, pinned: true, windowId: source.windowId }));
    await controller.handleYoutube(playerId, { type: "yt-blocked" });
    await controller.handleYoutube(playerId, videoState(false));
    await vi.advanceTimersByTimeAsync(2_499);
    expect(activations()).toEqual([]);
    expect(await view()).toMatchObject({ playing: false, needsGesture: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(activations()).toEqual([playerId]);
    await controller.handleYoutube(playerId, videoState(false, 1));
    expect(activations()).toEqual([playerId]);
    await controller.handleYoutube(playerId, videoState(true));
    expect(activations()).toEqual([playerId, source.id]);
    expect(await view()).toMatchObject({ playing: true, needsGesture: false });
  });

  it("初回が背面で開始したタブは 2 曲目以降も自動で前面に出さない", async () => {
    const { controller, create, update, activations, view } = fixture();
    await controller.start(source);
    await vi.advanceTimersByTimeAsync(2_499);
    await controller.handleYoutube(playerId, videoState(true));
    await vi.advanceTimersByTimeAsync(1);
    expect(update).not.toHaveBeenCalled();
    await controller.command("next");
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledExactlyOnceWith(playerId, { url: "https://www.youtube.com/watch?v=dummyVid002", pinned: true });
    await vi.advanceTimersByTimeAsync(7_500);
    expect(activations()).toEqual([]);
    expect(await view()).toMatchObject({ needsGesture: true, playerTabOpen: true });
  });

  it("前面でも再生が始まらなければ元へ戻して案内し、明示操作で前面に出せる", async () => {
    const { controller, activations, view } = fixture();
    await controller.start(source);
    await vi.advanceTimersByTimeAsync(7_500);
    expect(activations()).toEqual([playerId, source.id]);
    expect(await view()).toMatchObject({ playing: false, needsGesture: true, playerTabOpen: true });
    await controller.openTab();
    expect(activations()).toEqual([playerId, source.id, playerId]);
    await controller.handleYoutube(playerId, videoState(true));
    expect(await view()).toMatchObject({ playing: true, needsGesture: false });
  });

  it("閉じられたタブで停止し、次の再生だけ新しいタブで前面化を試せる", async () => {
    const { controller, create, activations, view } = fixture();
    await controller.start(source);
    await controller.handleYoutube(playerId, videoState(true));
    await controller.tabRemoved(playerId);
    expect(await view()).toMatchObject({ playing: false, needsGesture: false, playerTabOpen: false });
    await controller.start(source);
    expect(create).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(activations()).toEqual([playerId + 1]);
  });

  it("置き換え後の所有タブで再生報告を受け取り、次の曲も同じタブを使う", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await browser.replace(playerId, 99);
    expect(browser.session.playerTabId).toBe(99);
    await browser.controller.handleYoutube(99, videoState(true));
    expect(await browser.view()).toMatchObject({ playing: true });
    await browser.controller.command("next");
    expect(browser.create).toHaveBeenCalledTimes(1);
    expect(browser.update).toHaveBeenLastCalledWith(99, { url: "https://www.youtube.com/watch?v=dummyVid002", pinned: true });
  });

  it("前面化待ちの所有タブが置き換わったら新しい ID を前面に出す", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await browser.replace(playerId, 99);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(browser.activations()).toEqual([99]);
    await browser.controller.handleYoutube(99, videoState(true));
    expect(browser.activations()).toEqual([99, source.id]);
  });

  it("前面化待ちでワーカーが再起動したら残り時間で前面化する", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(1_000);
    await browser.restart();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(browser.activations()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(browser.activations()).toEqual([playerId]);
    await browser.controller.handleYoutube(playerId, videoState(true));
    expect(browser.activations()).toEqual([playerId, source.id]);
  });

  it("前面化期限後にワーカーが再起動したら期限切れの前面化を実行する", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await browser.restart(3_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.activations()).toEqual([playerId]);
  });

  it("前面化後にワーカーが再起動しても再生開始で元のタブへ戻す", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(2_500);
    await browser.restart();
    await browser.controller.handleYoutube(playerId, videoState(true));
    expect(browser.activations()).toEqual([playerId, source.id]);
    expect(await browser.view()).toMatchObject({ playing: true, needsGesture: false });
  });

  it("前面化の API 応答前にワーカーが停止しても確認期限後の再起動で即座に元へ戻す", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    browser.holdFocusUpdate();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(browser.activations()).toEqual([playerId]);
    await browser.restart(5_001);
    expect(browser.activations()).toEqual([playerId, source.id]);
    expect(await browser.view()).toMatchObject({ playing: false, needsGesture: true });
  });

  it.each([0, 5_000])("前面化後の再起動から期限までに再生しなければ元へ戻す (%i ms 停止)", async elapsed => {
    const browser = fixture();
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(3_500);
    await browser.restart(elapsed);
    if (elapsed === 0) {
      await vi.advanceTimersByTimeAsync(3_999);
      expect(browser.activations()).toEqual([playerId]);
      await vi.advanceTimersByTimeAsync(1);
    } else await vi.advanceTimersByTimeAsync(0);
    expect(browser.activations()).toEqual([playerId, source.id]);
    expect(await browser.view()).toMatchObject({ playing: false, needsGesture: true });
  });

  it.each([false, true])("自動前面化後に別タブへ移動して選び直したら自動復帰しない (再起動 %s)", async restart => {
    const browser = fixture();
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(2_500);
    await browser.activate(source.id);
    if (restart) await browser.restart();
    await browser.activate(playerId);
    await browser.controller.handleYoutube(playerId, videoState(true));
    expect(browser.activations()).toEqual([playerId]);
    expect(await browser.view()).toMatchObject({ playing: true, needsGesture: false });
  });
});
