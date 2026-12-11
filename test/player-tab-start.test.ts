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
  const urls = new Map<number, string>();
  const session: Record<string, unknown> = {};
  let reusableTab: number | undefined;
  const onTabAdopted = vi.fn(async (_id: number) => {});
  const create = vi.fn(async (properties: chrome.tabs.CreateProperties) => {
    const id = nextId++;
    existing.add(id);
    if (properties.url) urls.set(id, properties.url);
    return { id };
  });
  const update = vi.fn(async (id: number, properties: chrome.tabs.UpdateProperties) => {
    if (!existing.has(id)) throw Error("missing");
    if (properties.url) urls.set(id, properties.url);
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
      create, update, remove: vi.fn(), sendMessage: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(async (id: number) => {
        if (!existing.has(id)) throw Error("missing");
        return { id, active: activeId === id, windowId: source.windowId, url: urls.get(id) };
      }),
    },
    windows: { update: vi.fn(async () => {}) },
    scripting: { executeScript: vi.fn(async () => [{ result: true }]) },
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
    findReusableTab: () => reusableTab,
    onTabAdopted,
  });
  let controller = createController();
  return {
    get controller() { return controller; },
    create, update, session, data, urls, onTabAdopted, view: () => controller.view(viewOptions),
    represent(id: number, url?: string) {
      reusableTab = id;
      if (url !== undefined) { existing.add(id); urls.set(id, url); }
    },
    close(id: number) { existing.delete(id); urls.delete(id); },
    async navigateTab(url: string) {
      urls.set(playerId, url);
      await controller.tabUpdated(playerId, url);
    },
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
      if (urls.has(removedId)) urls.set(addedId, urls.get(removedId)!);
      urls.delete(removedId);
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

  it("releases a browsed player tab, cancels preparation without returning focus, and creates a new tab on play", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(browser.activations()).toEqual([playerId]);
    const port = { sender: { tab: { id: playerId } }, postMessage: vi.fn(), disconnect: vi.fn(),
      onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
    await browser.controller.connectYoutube(port);
    await browser.navigateTab("https://www.youtube.com/watch?v=okjnCrkO05A&list=RDokjnCrkO05A&start_radio=1");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.controller.tabId).toBeUndefined();
    expect(browser.session).toMatchObject({ playerTabId: null, playerTabStart: null, playerWantsPlay: false,
      playbackVideoId: null });
    expect(await browser.view()).toMatchObject({ current: { track: { youtubeId: videoIds[0] } },
      queueIndex: 0, queueLength: 2, playing: false, preparing: false, needsGesture: false, playerTabOpen: false });
    expect(port.postMessage).toHaveBeenLastCalledWith({ type: "yt-observe", active: false });
    expect(port.disconnect).toHaveBeenCalledOnce();
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    expect(browser.activations()).toEqual([playerId]);
    expect(browser.update.mock.calls.every(([, props]) => props.pinned === undefined)).toBe(true);
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(playerId, { type: "np-refresh" }, { frameId: 0 });
    await browser.controller.handleYoutube(playerId, { type: "yt-ended", videoId: videoIds[0] }, port);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(browser.data.player.queueIndex).toBe(0);
    expect(browser.data.library[0].plays).toBe(0);
    await browser.restart();
    expect(browser.controller.tabId).toBeUndefined();
    await browser.controller.start(source);
    expect(browser.create).toHaveBeenCalledTimes(2);
    expect(browser.controller.tabId).not.toBe(playerId);
  });

  it("preserves ownership with same video parameters and next-track navigation, including a late old URL event", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await browser.navigateTab(`https://www.youtube.com/watch?v=${videoIds[0]}&list=RD${videoIds[0]}&t=7`);
    await browser.controller.handleYoutube(playerId, videoState(true));
    await browser.controller.command("next");
    await browser.controller.tabUpdated(playerId, `https://www.youtube.com/watch?v=${videoIds[0]}`);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.controller.tabId).toBe(playerId);
    expect(browser.update).toHaveBeenCalledWith(playerId, { url: `https://www.youtube.com/watch?v=${videoIds[1]}`, pinned: true });
    expect(browser.create).toHaveBeenCalledOnce();
  });

  it.each([source.id, 99])("adopts a represented YouTube tab (%i), never pins or automatically activates it, including after restart", async id => {
    const browser = fixture();
    const oldUrl = "https://www.youtube.com/watch?v=okjnCrkO05A";
    browser.represent(id, oldUrl);
    await browser.controller.start(source);
    expect(browser.create).not.toHaveBeenCalled();
    expect(browser.update).toHaveBeenCalledExactlyOnceWith(id, { url: `https://www.youtube.com/watch?v=${videoIds[0]}` });
    expect(browser.onTabAdopted).toHaveBeenCalledExactlyOnceWith(id);
    expect(browser.session).toMatchObject({ playerTabId: id, playerTabAdopted: true, playerFirstTabPlay: false });
    // A queued URL notification from before the extension navigated is stale.
    await browser.controller.tabUpdated(id, oldUrl);
    await browser.controller.start(source);
    await browser.controller.command("toggle");
    expect(browser.update).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.controller.tabId).toBe(id);
    expect(await browser.view()).toMatchObject({ preparing: true });
    await browser.restart();
    expect(browser.controller.tabId).toBe(id);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await browser.view()).toMatchObject({ preparing: false, needsGesture: true });
    expect(browser.activations()).toEqual([]);
    await browser.controller.command("next");
    expect(browser.update).toHaveBeenLastCalledWith(id, { url: `https://www.youtube.com/watch?v=${videoIds[1]}` });
    await browser.controller.handleYoutube(id, videoState(true, 1));
    expect(await browser.view()).toMatchObject({ playing: true, preparing: false });
    expect(browser.create).not.toHaveBeenCalled();
    await browser.controller.reset();
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: id } }));
    expect(browser.session).toMatchObject({ playerTabId: null, playerTabAdopted: false });
  });

  it.each([undefined, "https://music.youtube.com/watch?v=okjnCrkO05A", "https://example.com/", "https://www.youtube.com.example.com/"])("creates a pinned tab if the represented source disappeared or is not www.youtube.com (%s)", async url => {
    const browser = fixture();
    browser.represent(99, url);
    await browser.controller.start(source);
    expect(browser.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ active: false, pinned: true }));
    expect(browser.update).not.toHaveBeenCalled();
    expect(browser.onTabAdopted).not.toHaveBeenCalled();
    expect(browser.session).toMatchObject({ playerTabId: playerId, playerTabAdopted: false });
  });

  it("creates a pinned tab if the adoption candidate closes during the update", async () => {
    const browser = fixture();
    browser.represent(99, "https://www.youtube.com/watch?v=okjnCrkO05A");
    browser.update.mockImplementationOnce(async () => { browser.close(99); throw new Error("missing"); });
    await browser.controller.start(source);
    expect(browser.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ active: false, pinned: true }));
    expect(browser.onTabAdopted).not.toHaveBeenCalled();
    expect(browser.session).toMatchObject({ playerTabId: playerId, playerTabAdopted: false });
  });

  it.each(["next", "prev"] as const)("readopts a released and represented tab on %s", async cmd => {
    const browser = fixture();
    await browser.controller.play("library", cmd === "next" ? 0 : 1, undefined, undefined, source);
    await browser.controller.handleYoutube(playerId, { ...videoState(true, cmd === "next" ? 0 : 1), currentTime: 20 });
    const oldUrl = "https://www.youtube.com/watch?v=okjnCrkO05A";
    await browser.navigateTab(oldUrl);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.controller.tabId).toBeUndefined();
    browser.represent(playerId, oldUrl);
    await browser.controller.command(cmd, undefined, source);
    expect(browser.create).toHaveBeenCalledOnce();
    expect(browser.session).toMatchObject({ playerTabId: playerId, playerTabAdopted: true });
    expect(browser.update).toHaveBeenLastCalledWith(playerId, { url: `https://www.youtube.com/watch?v=${videoIds[cmd === "next" ? 1 : 0]}` });
  });

  it.each([false, true])("keeps the tab through YouTube autoplay and queue advancement (URL first=%s)", async urlFirst => {
    const browser = fixture();
    await browser.controller.start(source);
    await browser.controller.handleYoutube(playerId, videoState(true));
    const autoplay = "https://www.youtube.com/watch?v=okjnCrkO05A&list=RDokjnCrkO05A";
    if (urlFirst) await browser.navigateTab(autoplay);
    await browser.controller.handleYoutube(playerId, { type: "yt-ended", videoId: videoIds[0] });
    if (!urlFirst) await browser.controller.tabUpdated(playerId, autoplay);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.controller.tabId).toBe(playerId);
    expect(browser.data.player.queueIndex).toBe(1);
    expect(browser.data.library[0].plays).toBe(1);
    expect(browser.urls.get(playerId)).toBe(`https://www.youtube.com/watch?v=${videoIds[1]}`);
  });

  it("does not restore ownership if the tab changed videos while the worker was asleep", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    browser.urls.set(playerId, "https://www.youtube.com/watch?v=okjnCrkO05A");
    await browser.restart();
    expect(browser.controller.tabId).toBeUndefined();
    expect(browser.session.playerTabId).toBeNull();
    expect(await browser.view()).toMatchObject({ preparing: false, playing: false, playerTabOpen: false });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it("再生開始を確認するまでは準備中を共有し、連続した開始・トグルを無視する", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    expect(await browser.view()).toMatchObject({ preparing: true, playing: false, needsGesture: false });
    await browser.controller.start(source);
    await browser.controller.command("toggle");
    expect(browser.create).toHaveBeenCalledTimes(1);
    expect(browser.update).not.toHaveBeenCalled();
    await browser.restart(1_000);
    expect(await browser.view()).toMatchObject({ preparing: true });
    await browser.controller.handleYoutube(playerId, videoState(false));
    expect(await browser.view()).toMatchObject({ preparing: true });
    await browser.controller.handleYoutube(playerId, videoState(true));
    expect(await browser.view()).toMatchObject({ preparing: false, playing: true });
  });

  it("確認期限で準備中を解除し、ユーザーが再試行できる", async () => {
    const browser = fixture();
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(7_500);
    expect(await browser.view()).toMatchObject({ preparing: false, needsGesture: true });
    await browser.controller.start(source);
    expect(await browser.view()).toMatchObject({ preparing: true, needsGesture: false });
    await browser.controller.tabRemoved(playerId);
    expect(await browser.view()).toMatchObject({ preparing: false, needsGesture: false });
  });

  it("タブの作成に失敗しても準備中を解除し、再試行できる", async () => {
    const browser = fixture();
    browser.create.mockRejectedValueOnce(new Error("create failed"));
    await expect(browser.controller.start(source)).rejects.toThrow("create failed");
    expect(await browser.view()).toMatchObject({ preparing: false, playing: false });
    await browser.controller.start(source);
    expect(browser.create).toHaveBeenCalledTimes(2);
    expect(await browser.view()).toMatchObject({ preparing: true });
  });

  it("keeps the paste-link prompt on repeated play without opening a tab", async () => {
    const browser = fixture();
    delete browser.data.library[0].track.youtubeId;
    await browser.controller.start(source);
    await browser.controller.command("toggle");
    expect(browser.create).not.toHaveBeenCalled();
    expect(browser.update).not.toHaveBeenCalled();
    expect(await browser.view()).toMatchObject({ queueIndex: 0, preparing: false, playing: false, videoLookupFailed: true });
  });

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
  it("離脱の確認中に接続したページへ、タブを手放さなかったときに TC の音量を送る", async () => {
    const browser = fixture();
    browser.data.settings = { ...browser.data.settings, volume: 35, muted: true };
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(2_500);
    const connect = () => {
      const port = { sender: { tab: { id: playerId } }, postMessage: vi.fn(), disconnect: vi.fn(),
        onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
      return port;
    };
    await browser.controller.connectYoutube(connect());
    const expected = browser.urls.get(playerId)!;
    await browser.navigateTab("https://www.youtube.com/watch?v=okjnCrkO05A");
    const page = connect();
    await browser.controller.connectYoutube(page);
    expect(page.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ cmd: "audio" }));

    browser.urls.set(playerId, expected);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.controller.tabId).toBe(playerId);
    expect(page.postMessage).toHaveBeenCalledWith({ type: "yt-cmd", cmd: "audio", volume: 35, muted: true });
  });

  it("操作の前に離脱の確認を済ませてタブを保ったときも TC の音量を送り直す", async () => {
    const browser = fixture();
    browser.data.settings = { ...browser.data.settings, volume: 35, muted: false };
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(2_500);
    const expected = browser.urls.get(playerId)!;
    await browser.navigateTab("https://www.youtube.com/watch?v=okjnCrkO05A");
    const page = { sender: { tab: { id: playerId } }, postMessage: vi.fn(), disconnect: vi.fn(),
      onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
    await browser.controller.connectYoutube(page);
    browser.urls.set(playerId, expected);
    await browser.controller.command("seek", 10);
    expect(browser.controller.tabId).toBe(playerId);
    expect(page.postMessage).toHaveBeenCalledWith({ type: "yt-cmd", cmd: "audio", volume: 35, muted: false });
  });
  it("離脱の確認中に来た新しいページには音量を当てず、利用者が選んだ動画ならそのまま手放す", async () => {
    const browser = fixture();
    browser.data.settings = { ...browser.data.settings, volume: 5, muted: true };
    await browser.controller.start(source);
    await vi.advanceTimersByTimeAsync(2_500);
    await browser.navigateTab("https://www.youtube.com/watch?v=okjnCrkO05A");
    const page = { sender: { tab: { id: playerId } }, postMessage: vi.fn(), disconnect: vi.fn(),
      onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
    await browser.controller.connectYoutube(page);
    expect(page.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.controller.tabId).toBeUndefined();
    expect(vi.mocked(page.postMessage).mock.calls).toEqual([[{ type: "yt-observe", active: false }]]);
  });
});
