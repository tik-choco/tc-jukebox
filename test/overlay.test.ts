// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayOutbound, OverlayState, PlayerView } from "../src/shared/messages";

const spotifyId = "DummySpotifyTrackId001";
const baseState: PlayerView = {
  playing: false, position: 0, duration: 0, queueIndex: 0, queueLength: 0,
  nearbyPeers: 0, onlinePeers: 0, network: "offline", needsGesture: false, overlayEnabled: true,
};
const current: PlayerView["current"] = {
  track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "ライブラリの曲", artist: "ライブラリの歌手", tags: [] },
  liked: false, likedBy: 2,
};
const page: NonNullable<OverlayState["page"]> = {
  site: "Spotify", title: "ページの曲", artist: "ページの歌手", playing: true, inLibrary: false, liked: false,
};

describe("ミニプレーヤーの音楽サイト表示", () => {
  let root: ShadowRoot;
  let receive: (message: OverlayOutbound) => void;
  const postMessage = vi.fn();
  let windowListeners: [string, EventListenerOrEventListenerObject][];
  let documentListeners: [string, EventListenerOrEventListenerObject][];

  beforeEach(() => {
    vi.useFakeTimers();
    postMessage.mockReset();
    location.href = "https://open.spotify.com/";
    windowListeners = [];
    documentListeners = [];
    const attachShadow = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, options) {
      root = attachShadow.call(this, options);
      return root;
    });
    const windowAdd = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
      windowListeners.push([type, listener]);
      windowAdd(type, listener, options);
    });
    const documentAdd = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
      documentListeners.push([type, listener]);
      documentAdd(type, listener, options);
    });
    vi.stubGlobal("requestAnimationFrame", vi.fn());
    vi.stubGlobal("chrome", {
      runtime: { id: "dummy-extension", connect: vi.fn(() => ({
        postMessage,
        onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
        onDisconnect: { addListener: vi.fn() },
      })) },
      storage: { local: { get: vi.fn(async () => ({})) }, onChanged: { addListener: vi.fn() } },
    });
  });

  afterEach(() => {
    for (const [type, listener] of windowListeners) window.removeEventListener(type, listener);
    for (const [type, listener] of documentListeners) document.removeEventListener(type, listener);
    document.querySelector("tc-jukebox-player")?.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function mount(url?: string): Promise<void> {
    if (url) location.href = url;
    await import("../src/content/overlay");
  }

  function update(state: Partial<PlayerView> = {}, pageState: OverlayState["page"] | null = page, extra: Partial<OverlayState> = {}): void {
    receive({ type: "state", state: { ...baseState, ...state }, page: pageState ?? undefined, ...extra });
  }

  function node<T extends Element = HTMLElement>(selector: string): T {
    const found = root.querySelector<T>(selector);
    expect(found, selector).not.toBeNull();
    return found!;
  }

  it("閉じたShadow DOMにページ曲をプレビューし、追加といいねを送信する", async () => {
    await mount();
    update();
    expect(document.querySelector("tc-jukebox-player")?.shadowRoot).toBeNull();
    expect(node(".title").textContent).toBe("ページの曲");
    expect(node(".page-label").textContent).toBe("Spotify で再生中");
    expect(node<HTMLElement>(".track").hidden).toBe(false);
    expect(node<HTMLElement>(".controls").hidden).toBe(true);
    expect(node<HTMLElement>(".page-row").hidden).toBe(true);
    expect(node(".heart").textContent).toBe("♡ いいね");
    node<HTMLButtonElement>(".page-add").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page" });
    node<HTMLButtonElement>(".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page", liked: true });
  });

  it("TC再生中は曲表示を保ち、ヘッダー下のページ行から操作する", async () => {
    await mount();
    update({ current, playing: true });
    expect(node(".title").textContent).toBe("ライブラリの曲");
    expect(node<HTMLElement>(".page-row").hidden).toBe(false);
    expect(node(".page-row span").textContent).toBe("Spotify で再生中: ページの曲 — ページの歌手");
    expect(node<HTMLElement>(".controls").hidden).toBe(false);
    node<HTMLButtonElement>(".page-row button").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page" });
    node<HTMLButtonElement>(".page-row button:last-child").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page", liked: true });
    node<HTMLButtonElement>(".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "like", value: undefined });
    update({ current, playing: false }, { ...page, playing: false });
    expect(node(".title").textContent).toBe("ページの曲");
    expect(node(".page-label").textContent).toBe("Spotify で一時停止中");
    expect(node<HTMLElement>(".controls").hidden).toBe(false);
    node<HTMLButtonElement>(".controls .toggle").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "toggle", value: undefined });
    update({ current }, null);
    expect(node(".title").textContent).toBe("ライブラリの曲");
  });

  it("追加済みといいねの状態を反映し、解除も送信する", async () => {
    await mount();
    update({}, { ...page, inLibrary: true, liked: true });
    expect(node<HTMLButtonElement>(".page-add").disabled).toBe(true);
    expect(node(".page-add").textContent).toBe("追加済み");
    expect(node(".heart").getAttribute("aria-pressed")).toBe("true");
    node<HTMLButtonElement>(".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page", liked: false });
    update({ current, playing: true }, { ...page, inLibrary: true, liked: true });
    expect(node<HTMLButtonElement>(".page-row button").disabled).toBe(true);
    expect(node(".page-row button:last-child").getAttribute("aria-pressed")).toBe("true");
    node<HTMLButtonElement>(".page-row button:last-child").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page", liked: false });
    receive({ type: "overlay-result", ok: true });
    expect(node('[role="status"]').textContent).toBe("ライブラリを更新しました");
  });

  it("外部文字列をテキストとして表示し、画像失敗時は背景に戻る", async () => {
    await mount();
    const artwork = "https://i.scdn.co/image/dummy-art";
    const external = { ...page, title: "<img src=x onerror=alert(1)>", artwork };
    update({}, external);
    expect(node(".title").textContent).toBe(external.title);
    expect(node(".title").children).toHaveLength(0);
    const image = node<HTMLImageElement>(".art img");
    expect(image.hidden).toBe(false);
    image.dispatchEvent(new Event("error"));
    expect(image.hidden).toBe(true);
    update({}, external);
    expect(image.hidden).toBe(true);
    update({}, { ...external, artwork: "https://i.scdn.co/image/dummy-next" });
    expect(image.hidden).toBe(false);
    update({}, { ...external, artwork: "https://example.com/untrusted.jpg" });
    expect(image.hidden).toBe(true);
  });

  it.each([
    ["track", "この曲"], ["album", "このアルバム"], ["playlist", "このプレイリスト"],
  ])("Spotify %sの未再生ページでURL追加を送る", async (kind, label) => {
    await mount(`https://open.spotify.com/intl-ja/${kind}/${spotifyId}`);
    update({}, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    expect(add.hidden).toBe(false);
    expect(add.textContent).toBe(`＋ ${label}を追加`);
    add.click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page-url" });
    receive({ type: "overlay-result", ok: false, error: "取得失敗" });
    expect(node('[role="status"]').textContent).toBe("取得失敗");
  });

  it("Spotifyのhistory遷移を検知し、対象外URLでは追加を隠す", async () => {
    await mount(`https://open.spotify.com/track/${spotifyId}`);
    update({}, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    history.pushState({}, "", `/playlist/${spotifyId}`);
    await vi.advanceTimersByTimeAsync(500);
    expect(add.textContent).toBe("＋ このプレイリストを追加");
    history.replaceState({}, "", `/album/${spotifyId}`);
    await vi.advanceTimersByTimeAsync(500);
    expect(add.textContent).toBe("＋ このアルバムを追加");
    history.pushState({}, "", "/search");
    await vi.advanceTimersByTimeAsync(500);
    expect(add.hidden).toBe(true);
    history.replaceState({}, "", "/track/invalid");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(add.hidden).toBe(true);
  });

  it("YouTube視聴ページの追加と最小化を維持し、再生タブではページ操作を隠す", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current }, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    expect(add.hidden).toBe(false);
    add.click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-current" });
    node<HTMLButtonElement>(".header button").click();
    expect(node(".player").classList.contains("minimized")).toBe(true);
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "overlay-ui", overlayUi: expect.objectContaining({ minimized: true }) }));
    node<HTMLElement>(".pill").click();
    expect(node(".player").classList.contains("minimized")).toBe(false);
    update({ current }, page, { isPlayerTab: true });
    expect(add.hidden).toBe(true);
    expect(node<HTMLElement>(".page-row").hidden).toBe(true);
    expect(node<HTMLElement>(".page-add").hidden).toBe(true);
    expect(node(".title").textContent).toBe("ライブラリの曲");
  });

  it("ヘッダーのドラッグ後に位置を保存し、ページ曲が消えると空の表示へ戻る", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 50, y: 60, minimized: false } });
    const header = node<HTMLElement>(".header");
    header.setPointerCapture = vi.fn();
    header.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 50, clientY: 60 }));
    header.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 90, clientY: 110 }));
    header.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-ui", overlayUi: { x: 90, y: 110, minimized: false } });
    update({}, null);
    expect(node<HTMLElement>(".track").hidden).toBe(true);
    expect(node<HTMLElement>(".page-add").hidden).toBe(true);
    expect(node<HTMLElement>(".empty").hidden).toBe(false);
    update({ overlayEnabled: false });
    expect((document.querySelector("tc-jukebox-player") as HTMLElement).style.display).toBe("none");
  });
});
