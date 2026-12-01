// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayOutbound, OverlayState, PlayerView, PageMediaCommand, PageMediaReply } from "../src/shared/messages";

const spotifyId = "DummySpotifyTrackId001";
const baseState: PlayerView = {
  volume: 80, muted: false,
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
  let disconnect: () => void;
  let mediaCommand: (message: PageMediaCommand, sender: Partial<chrome.runtime.MessageSender>, reply: (result: PageMediaReply) => void) => boolean | void;
  const postMessage = vi.fn();
  const sendMessage = vi.fn();
  let windowListeners: [string, EventListenerOrEventListenerObject][];
  let documentListeners: [string, EventListenerOrEventListenerObject][];
  let reducedMotion: boolean;
  let frameId: number;
  let frames: Map<number, FrameRequestCallback>;
  const animateElement = vi.fn();
  let originalAnimate: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    // Assert the assigned URL while keeping happy-dom on its empty document.
    vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(function (this: HTMLIFrameElement, value) {
      this.dataset.testSrc = value;
    });
    postMessage.mockReset();
    sendMessage.mockReset().mockResolvedValue({ ok: true });
    location.href = "https://open.spotify.com/";
    windowListeners = [];
    documentListeners = [];
    reducedMotion = false;
    frameId = 0;
    frames = new Map();
    originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
    animateElement.mockReset().mockImplementation(() => ({ cancel: vi.fn(), finished: new Promise(() => undefined) }));
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animateElement });
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      matches: reducedMotion && query.includes("prefers-reduced-motion"), media: query,
      onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    } as MediaQueryList));
    const getBounds = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains("player")) return getBounds.call(this);
      const host = this.getRootNode() instanceof ShadowRoot ? (this.getRootNode() as ShadowRoot).host as HTMLElement : undefined;
      return new DOMRect(Number.parseFloat(host?.style.left || "0"), Number.parseFloat(host?.style.top || "0"), 318,
        this.classList.contains("minimized") ? 52 : 360);
    });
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
    vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    }));
    vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => frames.delete(id)));
    vi.stubGlobal("chrome", {
      runtime: { id: "dummy-extension", sendMessage, getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
        onMessage: { addListener: (listener: typeof mediaCommand) => { mediaCommand = listener; }, removeListener: vi.fn() },
        connect: vi.fn(() => ({
        postMessage,
        disconnect: vi.fn(),
        onMessage: { addListener: (listener: typeof receive) => { receive = listener; }, removeListener: vi.fn() },
        onDisconnect: { addListener: (listener: () => void) => { disconnect = listener; }, removeListener: vi.fn() },
      })) },
      storage: { local: { get: vi.fn(async () => ({})) }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
    });
  });

  afterEach(() => {
    for (const [type, listener] of windowListeners) window.removeEventListener(type, listener);
    for (const [type, listener] of documentListeners) {
      document.removeEventListener(type, listener);
      document.removeEventListener(type, listener, true);
    }
    document.querySelectorAll("[data-test-page-media]").forEach(media => media.remove());
    for (const host of document.querySelectorAll("[data-tc-jukebox-player]")) host.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalAnimate) Object.defineProperty(Element.prototype, "animate", originalAnimate);
    else Reflect.deleteProperty(Element.prototype, "animate");
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function mount(url?: string): Promise<void> {
    if (url) location.href = url;
    await import("../src/content/overlay");
  }

  it("古い印付きホストを起動時に取り除き、閉じたホストを1つだけ残す", async () => {
    const oldHosts = [document.createElement("div"), document.createElement("div")];
    for (const host of oldHosts) {
      host.dataset.tcJukeboxPlayer = "";
      host.attachShadow({ mode: "closed" });
      host.dataset.tcJukeboxOwner = "b7c0de54a12893f6";
      document.body.append(host);
    }
    const unrelated = document.createElement("div");
    document.body.append(unrelated);
    try {
      await mount();
      expect(oldHosts.every(host => !host.isConnected)).toBe(true);
      expect(document.querySelectorAll("[data-tc-jukebox-player]")).toHaveLength(1);
      expect(root.host.isConnected).toBe(true);
      expect(root.host.shadowRoot).toBeNull();
      expect(unrelated.isConnected).toBe(true);
    } finally {
      unrelated.remove();
    }
  });

  it("ページ側のプレーヤー属性だけを持つ要素と所有印が異なる要素を残す", async () => {
    const pageElement = document.createElement("div");
    pageElement.dataset.tcJukeboxPlayer = "page-owned";
    const otherOwner = document.createElement("div");
    otherOwner.dataset.tcJukeboxPlayer = "other-owned";
    otherOwner.dataset.tcJukeboxOwner = "other-owner";
    document.body.append(pageElement, otherOwner);

    await mount();

    expect(pageElement.isConnected).toBe(true);
    expect(otherOwner.isConnected).toBe(true);
    expect(root.host.getAttribute("data-tc-jukebox-owner")).toBe("b7c0de54a12893f6");
    expect(root.host.shadowRoot).toBeNull();
  });

  it.each([false, true])("プレーヤータブに切り替えるとページ曲と保留を即座に消す（playing=%s）", async playing => {
    await mount();
    update({ current, playing }, { ...page, trackId: "spotify:track-a" });
    finishAnimations();
    expect(node<HTMLElement>(playing ? ".page-row" : ".page-label").hidden).toBe(false);
    update({ current, playing }, { ...page, trackId: "spotify:track-b", title: "保留中の曲" });
    await vi.advanceTimersByTimeAsync(250);

    update({ current, playing }, page, { isPlayerTab: true });

    expect(node<HTMLElement>(".page-row").hidden).toBe(true);
    expect(node<HTMLElement>(".page-label").hidden).toBe(true);
    expect(node(".page-row span").textContent).toBe("");
    expect(node(".title").textContent).toBe(current!.track.title);
    expect(root.querySelector(".row-old, .crossfade-old")).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(node<HTMLElement>(".page-row").hidden).toBe(true);
    expect(node<HTMLElement>(".page-label").hidden).toBe(true);
    expect(node(".title").textContent).toBe(current!.track.title);
  });

  it.each([false, true])("プレーヤータブに切り替えると退出アニメーション中のページ曲も消す（playing=%s）", async playing => {
    await mount();
    update({ current, playing });
    finishAnimations();
    update({ current, playing }, null);
    await vi.advanceTimersByTimeAsync(500);
    expect(root.querySelector(playing ? ".row-old" : ".page-label.crossfade-old")).not.toBeNull();

    update({ current, playing }, null, { isPlayerTab: true });

    expect(root.querySelector(".row-old, .page-label.crossfade-old, .page-preview-old")).toBeNull();
    expect(node<HTMLElement>(".page-row").hidden).toBe(true);
    expect(node<HTMLElement>(".page-label").hidden).toBe(true);
  });

  it("拡張機能が無効になってポートが切断されたらホストを外して再接続しない", async () => {
    await mount();
    update({ current, playing: true }, { ...page, trackId: "spotify:track-a" });
    update({ current, playing: true }, null);
    const host = root.host;
    const connect = vi.mocked(chrome.runtime.connect);
    const initialCalls = connect.mock.calls.length;
    Reflect.deleteProperty(chrome.runtime, "id");
    disconnect();
    expect(host.isConnected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event("pageshow"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(30000);
    expect(connect).toHaveBeenCalledTimes(initialCalls);
    expect(host.isConnected).toBe(false);
  });

  it("ポート接続が例外を投げたらホストを外して再接続しない", async () => {
    const connect = vi.mocked(chrome.runtime.connect);
    connect.mockImplementation(() => { throw new Error("Extension context invalidated."); });
    await mount();
    expect(document.querySelector("[data-tc-jukebox-player]")).toBeNull();
    await vi.advanceTimersByTimeAsync(30000);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("ページの曲が500ms以内にA→なし→Aへ戻っても行とFLIPが揺れない（playing=%s）", async playing => {
    await mount();
    const trackA = { ...page, trackId: "spotify:track-a" };
    update({ current, playing }, trackA);
    await vi.advanceTimersByTimeAsync(500);
    finishAnimations();
    const row = node<HTMLElement>(".page-row");
    const label = node<HTMLElement>(".page-label");
    const before = [row.hidden, label.hidden, row.textContent, label.textContent];
    animateElement.mockClear();

    update({ current, playing }, null);
    await vi.advanceTimersByTimeAsync(250);
    expect([row.hidden, label.hidden, row.textContent, label.textContent]).toEqual(before);
    update({ current, playing }, { ...trackA });
    await vi.advanceTimersByTimeAsync(500);
    expect([row.hidden, label.hidden, row.textContent, label.textContent]).toEqual(before);
    expect(animateElement).not.toHaveBeenCalled();
  });

  it("ページの曲がBに変わって500ms安定したら行を切り替える", async () => {
    await mount();
    const trackA = { ...page, trackId: "spotify:track-a" };
    const trackB = { ...page, trackId: "spotify:track-b", title: "切替後の曲" };
    update({ current, playing: true }, trackA);
    const row = node<HTMLElement>(".page-row");
    const previous = row.textContent;
    update({ current, playing: true }, trackB);
    await vi.advanceTimersByTimeAsync(499);
    expect(row.textContent).toBe(previous);
    // Repeated background snapshots of the same candidate must not restart its wait.
    update({ current, playing: true }, { ...trackB });
    await vi.advanceTimersByTimeAsync(1);
    expect(row.hidden).toBe(false);
    expect(row.textContent).toContain(trackB.title);
  });

  it("非表示からのページ行も500ms安定してから表示する", async () => {
    await mount();
    update({ current, playing: true }, null);
    const row = node<HTMLElement>(".page-row");
    expect(row.hidden).toBe(true);
    update({ current, playing: true }, { ...page, trackId: "spotify:track-a" });
    await vi.advanceTimersByTimeAsync(499);
    expect(row.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(row.hidden).toBe(false);
  });

  it("ページの曲が500ms以内にA→B→Aへ戻ったら別オブジェクトでも切り替えない", async () => {
    await mount();
    const trackA = { ...page, trackId: "spotify:track-a" };
    update({ current, playing: true }, trackA);
    finishAnimations();
    const row = node<HTMLElement>(".page-row");
    const previous = row.textContent;
    animateElement.mockClear();
    update({ current, playing: true }, { ...page, trackId: "spotify:track-b", title: "切替候補の曲" });
    await vi.advanceTimersByTimeAsync(250);
    update({ current, playing: true }, { ...trackA });
    await vi.advanceTimersByTimeAsync(500);
    expect(row.textContent).toBe(previous);
    expect(animateElement).not.toHaveBeenCalled();
  });

  it.each(["visibilitychange", "pagehide"])("%sで保留中のページ行の変更を取り消す", async eventType => {
    await mount();
    update({ current, playing: true }, { ...page, trackId: "spotify:track-a" });
    finishAnimations();
    const row = node<HTMLElement>(".page-row");
    const previous = row.textContent;
    animateElement.mockClear();
    update({ current, playing: true }, null);
    await vi.advanceTimersByTimeAsync(250);
    if (eventType === "visibilitychange") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event(eventType));
    } else window.dispatchEvent(new Event(eventType));
    await vi.advanceTimersByTimeAsync(1000);
    expect(row.hidden).toBe(false);
    expect(row.textContent).toBe(previous);
    expect(animateElement).not.toHaveBeenCalled();
  });

  it.each(["visible", "hidden", "pagehide"])("A→clear→B では最新曲を表示する（%s）", async visibility => {
    await mount();
    const trackA = { ...page, trackId: "spotify:track-a" };
    const trackB = { ...page, trackId: "spotify:track-b", title: "Next" };
    update({}, trackA);
    update({}, null);
    await vi.advanceTimersByTimeAsync(250);
    if (visibility === "hidden") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
    } else if (visibility === "pagehide") window.dispatchEvent(new Event("pagehide"));
    update({}, trackB);
    if (visibility !== "visible") {
      await vi.advanceTimersByTimeAsync(1000);
      expect(node(".title").textContent).toBe(trackA.title);
      if (visibility === "hidden") {
        vi.spyOn(document, "hidden", "get").mockReturnValue(false);
        document.dispatchEvent(new Event("visibilitychange"));
      } else window.dispatchEvent(new Event("pageshow"));
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(node(".title").textContent).toBe(trackB.title);
    expect(node<HTMLElement>(".page-label").hidden).toBe(false);
    expect(node<HTMLButtonElement>(".page-add").disabled).toBe(false);
  });

  it("同じ trackId の曲情報変更は clear の待ち時間を取り消して即時反映する", async () => {
    await mount();
    const first = { ...page, trackId: "ext:a" };
    update({}, first);
    update({}, null);
    await vi.advanceTimersByTimeAsync(250);
    update({}, { ...first, title: "Updated title" });
    expect(node(".title").textContent).toBe("Updated title");
    await vi.advanceTimersByTimeAsync(1000);
    expect(node(".title").textContent).toBe("Updated title");
  });

  it("keeps expanded and minimized play buttons labelled and pressed with playback", async () => {
    await mount();
    update({ current, playing: true }, null);
    for (const button of root.querySelectorAll(".playback-button--primary")) {
      expect(button.classList.contains("filled")).toBe(true);
      expect(button.getAttribute("aria-label")).toBe("一時停止");
      expect(button.getAttribute("aria-pressed")).toBe("true");
    }
    update({ current, playing: false }, null);
    for (const button of root.querySelectorAll(".playback-button--primary")) {
      expect(button.getAttribute("aria-label")).toBe("再生");
      expect(button.getAttribute("aria-pressed")).toBe("false");
    }
    expect(root.querySelectorAll(".controls .tonal.playback-button")).toHaveLength(2);
  });

  it("lights only the displayed library cover and clears it for a fallback page", async () => {
    await mount();
    const artwork = "https://i.ytimg.com/vi/dummyVid001/default.jpg";
    update({ current: { ...current!, track: { ...current!.track, artwork } }, playing: true }, null);
    expect(root.querySelector(".artwork-lighting img")?.getAttribute("src")).toBe(artwork);
    update({ current: undefined, playing: false }, { ...page, artwork });
    expect(root.querySelector(".artwork-lighting img")).toBeNull();
    expect(root.querySelector(".art img")?.hasAttribute("src")).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(root.querySelector(".art img")?.getAttribute("src")).toBe(artwork);
  });

  it("shows GLOBAL audio as preview text while preventing like and queue actions", async () => {
    await mount();
    update({ current: undefined, playing: false, duration: 5,
      preview: { title: "<img src=x>", playing: false, loading: false, position: 0, duration: 5 } }, null);
    expect(node(".title").textContent).toBe("<img src=x>");
    expect(node(".title").querySelector("img")).toBeNull();
    expect(node(".artist").textContent).toBe("近くの人の AI 曲 (試聴)");
    expect(node<HTMLElement>(".heart").hidden).toBe(true);
    expect(node<HTMLButtonElement>('.controls button[aria-label="前へ"]').disabled).toBe(true);
    expect(node<HTMLButtonElement>('.controls button[aria-label="次へ"]').disabled).toBe(true);
    expect(node<HTMLElement>(".playlist-add").hidden).toBe(true);
    node<HTMLButtonElement>(".toggle").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "toggle", value: undefined });
    expect(node(".pill-title").textContent).toContain("近くの人の AI 曲 (試聴)");
  });

  it("guides users to onboarding while keeping local playback controls available", async () => {
    await mount();
    update({ consentPending: true, current }, null);
    expect(node<HTMLElement>(".consent-notice").hidden).toBe(false);
    const welcome = [...root.querySelectorAll("button")].find(button => button.textContent === "はじめに")!;
    welcome.click();
    expect(postMessage).toHaveBeenCalledWith({ type: "open-dashboard", welcome: true });
    expect(node<HTMLButtonElement>(".toggle").disabled).toBe(false);
    update({ consentPending: false }, null);
    expect(node<HTMLElement>(".consent-notice").hidden).toBe(true);
  });

  it("hides an already injected overlay when all-site access is revoked", async () => {
    await mount("https://ordinary.example.test/");
    update({ allSitesEnabled: true });
    expect(node<HTMLElement>(".player").hidden).toBe(false);
    update({ allSitesEnabled: false });
    vi.runOnlyPendingTimers();
    expect(node<HTMLElement>(".player").hidden).toBe(true);
  });

  it("hides the nearby peer count by default and shows it only with developer info enabled", async () => {
    await mount();
    update({ network: "online", nearbyPeers: 3 });
    expect(node<HTMLElement>(".footer .peer-info").hidden).toBe(true);
    update({ network: "online", nearbyPeers: 3, showDeveloperInfo: true });
    expect(node<HTMLElement>(".footer .peer-info").hidden).toBe(false);
    expect(node<HTMLElement>(".footer .peer-info").textContent).toContain("近くのピア：3人");
    update({ network: "online", nearbyPeers: 3, showDeveloperInfo: false });
    expect(node<HTMLElement>(".footer .peer-info").hidden).toBe(true);
  });

  it("shares volume between expanded and minimized controls without expanding the pill", async () => {
    await mount();
    update({ current, volume: 45, muted: true }, null);
    const slider = node<HTMLInputElement>('.controls input[aria-label="音量"]');
    expect(slider.value).toBe("45");
    expect(slider.getAttribute("aria-valuetext")).toBe("45%");
    expect(node('.controls .volume-mute').getAttribute("aria-pressed")).toBe("true");
    node<HTMLButtonElement>('.header button[aria-label="最小化"]').click();
    node<HTMLButtonElement>('.pill .volume-mute').click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "mute", value: undefined });
    expect(node('.player').classList.contains("minimized")).toBe(true);
    expect(node('.pill').querySelector('input')).toBeNull();
  });

  it("keeps slider and minimized speaker gestures out of player dragging", async () => {
    await mount();
    update({ current, volume: 80, muted: false }, null, { overlayUi: { x: 100, y: 120, minimized: false } });
    const slider = node<HTMLInputElement>('.volume-slider');
    pointer(slider, "pointerdown", 110, 130);
    pointer(slider, "pointermove", 150, 160);
    flushFrame();
    expect(node('.player').classList.contains('dragging')).toBe(false);
    slider.value = '40';
    slider.dispatchEvent(new Event('input'));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "volume", value: 40 });
    node<HTMLButtonElement>('.header button[aria-label="最小化"]').click();
    const speaker = node<HTMLButtonElement>('.pill .volume-mute');
    pointer(speaker, "pointerdown", 110, 130);
    pointer(speaker, "pointermove", 150, 160);
    flushFrame();
    expect(node('.player').classList.contains('dragging')).toBe(false);
  });

  it("guides blocked side panel playback to its play button", async () => {
    await mount();
    update({ current, output: "embed", needsGesture: true }, null);
    expect(node(".notice").textContent).toContain("サイドパネルの ▶ 再生");
  });

  it("starts playback through the background and keeps the page free of video frames", async () => {
    await mount("https://example.test/");
    update({ current }, null);
    node<HTMLButtonElement>(".toggle").click();
    expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "start-playback", playbackTarget: undefined });
    expect(root.querySelector("iframe, .overlay-video, .enable-in-page, .play-here, [role=dialog]")).toBeNull();
    node<HTMLButtonElement>('.header button[aria-label="最小化"]').click();
    expect(root.querySelector("iframe, .overlay-video")).toBeNull();
  });

  it("opens the owned player tab from its remote control", async () => {
    await mount("https://example.test/");
    update({ current, output: "tab", playerTabOpen: true, needsGesture: true }, null);
    const open = [...root.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "プレーヤーのタブを開く")!;
    open.click();
    expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "open-player-tab" });
    expect(node(".notice").textContent).toContain("▶ 再生");
  });

  function update(state: Partial<PlayerView> = {}, pageState: OverlayState["page"] | null = page, extra: Partial<OverlayState> = {}): void {
    receive({ type: "state", state: { ...baseState, ...state }, siteHidden: false, page: pageState ?? undefined, ...extra });
  }

  function node<T extends Element = HTMLElement>(selector: string): T {
    const found = root.querySelector<T>(selector);
    expect(found, selector).not.toBeNull();
    return found!;
  }

  function mockMedia(tag: "video" | "audio" = "video", container: HTMLElement = document.body) {
    const media = document.createElement(tag);
    media.dataset.testPageMedia = "";
    const status = { paused: false, ended: false, duration: 120, readyState: 1, seekable: true };
    let position = 30;
    Object.defineProperties(media, {
      paused: { get: () => status.paused },
      ended: { get: () => status.ended },
      duration: { get: () => status.duration },
      readyState: { get: () => status.readyState },
      currentTime: { get: () => position, set: (value: number) => { position = value; } },
      seekable: { get: () => ({ length: status.seekable ? 1 : 0, start: () => 0, end: () => status.duration }) },
    });
    const play = vi.spyOn(media, "play").mockImplementation(async () => {
      status.paused = status.ended = false;
      media.dispatchEvent(new Event("play"));
    });
    const pause = vi.spyOn(media, "pause").mockImplementation(() => {
      status.paused = true;
      media.dispatchEvent(new Event("pause"));
    });
    container.append(media);
    return { media, status, play, pause };
  }

  function mockYoutubeMedia() {
    const container = document.createElement("div");
    container.id = "movie_player";
    container.className = "html5-video-player";
    container.dataset.testPageMedia = "";
    document.body.append(container);
    const mocked = mockMedia("video", container);
    mocked.media.className = "html5-main-video";
    return { ...mocked, container };
  }

  const youtubeUrl = "https://www.youtube.com/watch?v=dummyVid001";
  const youtubePage = { ...page, site: "YouTube", youtubePageKey: "yt:dummyVid001" };

  function flushFrame(): void {
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(performance.now());
  }

  function pointer(target: HTMLElement, type: string, x: number, y: number, pointerId = 1): void {
    if (!vi.isMockFunction(target.setPointerCapture)) target.setPointerCapture = vi.fn();
    if (!vi.isMockFunction(target.releasePointerCapture)) target.releasePointerCapture = vi.fn();
    if (!vi.isMockFunction(target.hasPointerCapture)) target.hasPointerCapture = vi.fn(() => true);
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId, clientX: x, clientY: y }));
  }

  function savedUi(): { x: number; y: number; minimized: boolean } | undefined {
    return postMessage.mock.calls.map(([message]) => message).filter(message => message.type === "overlay-ui").at(-1)?.overlayUi;
  }

  function finishAnimations(): void {
    for (const animation of animateElement.mock.results.map(call => call.value)) animation?.onfinish?.();
  }

  function undoButton(): HTMLButtonElement {
    const undo = [...root.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "元に戻す");
    expect(undo).toBeDefined();
    return undo!;
  }

  it.each([false, true])("×でメニューを出さず即座にこのタブだけ閉じる (minimized=%s)", async minimized => {
    await mount();
    update({ current, playing: true }, page, { overlayUi: { x: 100, y: 120, minimized } });
    postMessage.mockClear();
    const close = node<HTMLButtonElement>(`${minimized ? ".pill" : ".header"} button[aria-label="このタブで閉じる"]`);
    expect(close.title).toBe("このタブで閉じる");
    for (const attribute of ["aria-controls", "aria-expanded", "aria-haspopup"]) expect(close.hasAttribute(attribute)).toBe(false);
    close.click();
    expect(postMessage.mock.calls).toEqual([[{ type: "overlay-hide", scope: "tab" }]]);
    expect(node(".player").hasAttribute("inert")).toBe(true);
    expect(root.querySelector('.close-menu, [role="menu"]')).toBeNull();
    finishAnimations();
    expect(node<HTMLElement>(".player").hidden).toBe(true);
  });

  it("このタブだけ閉じる状態を保存し、状態更新後も非表示を保つ", async () => {
    await mount();
    update({ current, playing: true });
    postMessage.mockClear();
    node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]').click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    finishAnimations();
    expect(node<HTMLElement>(".player").hidden).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: "overlay-hide", scope: "tab" });
    update({ current, playing: true }, page, { tabHidden: true });
    expect(node<HTMLElement>(".player").hidden).toBe(true);
  });

  it("このタブの非表示をトーストから取り消す", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]').click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    finishAnimations();
    expect(undoButton().parentElement?.textContent).toContain("ミニプレーヤーを閉じました。拡張機能のアイコンから再表示・サイト別設定ができます。");
    undoButton().click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-unhide", scope: "tab" });
    receive({ type: "overlay-visibility-result", request: "overlay-unhide", scope: "tab", ok: true, changed: true });
    expect(node<HTMLElement>(".player").hidden).toBe(false);
    expect(node<HTMLElement>(".close-toast").hidden).toBe(true);
  });

  it("閉じたトーストは4秒後に消える", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]').click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    const toast = undoButton().parentElement!;
    expect(toast.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(3999);
    expect(toast.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(toast.hidden).toBe(true);
  });

  it("非表示の保存に失敗したときはプレーヤーを再表示する", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]').click();
    finishAnimations();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: false, error: "ダミーの保存エラー" });
    expect(node<HTMLElement>(".player").hidden).toBe(false);
    expect(root.textContent).toContain("ダミーの保存エラー");
  });

  it("非表示の応答前に切断されても再接続後にやり直せる", async () => {
    await mount();
    update();
    const close = node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]');
    close.click();
    expect(node(".player").hasAttribute("inert")).toBe(true);
    disconnect();
    expect(node(".player").hasAttribute("inert")).toBe(false);
    vi.advanceTimersByTime(500);
    postMessage.mockClear();
    close.click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-hide", scope: "tab" });
  });

  it("ブラウザーのキャッシュから復元したページでもタブの非表示状態を受け取る", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]').click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    finishAnimations();
    expect(node<HTMLElement>(".player").hidden).toBe(true);
    const pageShow = new Event("pageshow");
    Object.defineProperty(pageShow, "persisted", { value: true });
    window.dispatchEvent(pageShow);
    update({}, page, { tabHidden: true });
    finishAnimations();
    expect(node<HTMLElement>(".player").hidden).toBe(true);
    expect(node<HTMLElement>(".close-toast").hidden).toBe(true);
  });

  it("このタブの非表示はSPA画面移動でも維持される", async () => {
    await mount("https://open.spotify.com/search");
    update();
    node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]').click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    finishAnimations();
    history.pushState({}, "", "/collection");
    await vi.advanceTimersByTimeAsync(500);
    expect(node<HTMLElement>(".player").hidden).toBe(true);
  });

  it("サイトが非表示の状態では表示せず、解除の状態で再表示する", async () => {
    await mount();
    update({}, page, { siteHidden: true });
    expect(node<HTMLElement>(".player").hidden).toBe(true);
    update({}, page, { siteHidden: false });
    expect(node<HTMLElement>(".player").hidden).toBe(false);
  });

  it("ピルの閉じるボタンでは4px以上動かしてもドラッグや展開を始めない", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const close = node<HTMLButtonElement>('.pill button[aria-label="このタブで閉じる"]');
    const pill = node<HTMLElement>(".pill");
    pill.setPointerCapture = vi.fn();
    pointer(close, "pointerdown", 110, 130);
    pointer(close, "pointermove", 140, 160);
    pointer(close, "pointerup", 140, 160);
    close.click();
    expect(pill.setPointerCapture).not.toHaveBeenCalled();
    expect(savedUi()).toBeUndefined();
    expect(node(".player").classList.contains("minimized")).toBe(true);
    expect(root.querySelector('[role="menu"]')).toBeNull();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-hide", scope: "tab" });
  });

  it.each([false, true])("閉じるアニメーションがreduced-motion=%sに従う", async reduced => {
    reducedMotion = reduced;
    await mount();
    update();
    animateElement.mockClear();
    node<HTMLButtonElement>('.header button[aria-label="このタブで閉じる"]').click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    const playerAnimations = animateElement.mock.calls.filter((_, index) => animateElement.mock.contexts[index] === node(".player"));
    if (reduced) {
      expect(playerAnimations).toHaveLength(0);
      expect(node<HTMLElement>(".player").hidden).toBe(true);
    } else {
      expect(playerAnimations.length).toBeGreaterThan(0);
      const frames = playerAnimations.at(-1)![0] as Keyframe[];
      expect(frames.at(-1)?.opacity).toBe(0);
      expect(frames.at(-1)?.transform).toContain("scale(");
    }
  });

  it("閉じたShadow DOMにページ曲をプレビューし、追加といいねを送信する", async () => {
    await mount();
    update();
    expect(document.querySelector("[data-tc-jukebox-player]")?.shadowRoot).toBeNull();
    expect(node(".title").textContent).toBe("ページの曲");
    expect(node(".page-label").textContent).toBe("Spotify で再生中");
    expect(node<HTMLElement>(".track").hidden).toBe(false);
    expect(node<HTMLElement>(".controls").hidden).toBe(false);
    expect(node<HTMLButtonElement>(".toggle").disabled).toBe(true);
    expect(node<HTMLElement>(".page-row").hidden).toBe(true);
    expect(node(".heart").getAttribute("aria-pressed")).toBe("false");
    expect(node(".heart svg").getAttribute("fill")).toBe("none");
    node<HTMLButtonElement>(".page-add").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page" }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true });
    node<HTMLButtonElement>(".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page", liked: true }));
  });

  it("TC再生中は曲表示を保ち、ヘッダー下のページ行から操作する", async () => {
    await mount();
    update({ current, playing: true });
    expect(node(".title").textContent).toBe("ライブラリの曲");
    expect(node<HTMLElement>(".page-row").hidden).toBe(false);
    expect(node(".page-row span").textContent).toBe("Spotify で再生中: ページの曲 — ページの歌手");
    expect(node<HTMLElement>(".controls").hidden).toBe(false);
    node<HTMLButtonElement>(".page-row button").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page" }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true });
    node<HTMLButtonElement>(".page-row button:last-child").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page", liked: true }));
    node<HTMLButtonElement>(".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "like", value: undefined });
    update({ current, playing: false }, { ...page, playing: false });
    expect(node(".title").textContent).toBe("ページの曲");
    expect(node(".page-label").textContent).toBe("Spotify で一時停止中");
    expect(node<HTMLElement>(".controls").hidden).toBe(false);
    expect(node<HTMLButtonElement>(".toggle").disabled).toBe(true);
    node<HTMLButtonElement>(".controls .toggle").click();
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start-playback" }));
    update({ current }, null);
    await vi.advanceTimersByTimeAsync(500);
    expect(node(".title").textContent).toBe("ライブラリの曲");
  });

  it("YouTubeプレビューはキューが空でもメイン動画のイベントで展開・最小化の再生表示を同期し、両方から操作できる", async () => {
    await mount(youtubeUrl);
    const unrelated = mockMedia();
    const { media, status, play, pause } = mockYoutubeMedia();
    update({}, { ...youtubePage, playing: false });
    const main = node<HTMLButtonElement>(".toggle");
    const pill = node<HTMLButtonElement>(".pill .playback-button--primary");
    const assertPlaying = (playing: boolean) => {
      for (const button of [main, pill]) {
        expect(button.disabled).toBe(false);
        expect(button.getAttribute("aria-label")).toBe(playing ? "一時停止" : "再生");
        expect(button.getAttribute("aria-pressed")).toBe(String(playing));
        const icon = button.querySelector("svg");
        expect(icon?.getAttribute("stroke")).toBe("currentColor");
        expect(icon?.getAttribute("aria-hidden")).toBe("true");
        expect(icon?.getAttribute("focusable")).toBe("false");
      }
      expect(node(".page-label").textContent).toBe(playing ? "YouTube で再生中" : "YouTube で一時停止中");
    };
    assertPlaying(true); // Actual media wins over a delayed background snapshot.
    expect(node<HTMLElement>(".controls").hidden).toBe(false);
    for (const label of ["前へ", "次へ"]) {
      const button = node<HTMLButtonElement>(`.controls button[aria-label="${label}"]`);
      expect(button.hidden).toBe(true);
      expect(button.disabled).toBe(true);
      button.click();
    }
    expect(node<HTMLElement>(".controls .volume-control").hidden).toBe(true);
    expect(node<HTMLElement>(".pill .volume-control").hidden).toBe(true);
    expect(node<HTMLElement>(".playback-modes").hidden).toBe(true);
    main.click();
    expect(pause).toHaveBeenCalledOnce();
    assertPlaying(false);
    main.click();
    expect(play).toHaveBeenCalledOnce();
    assertPlaying(true);
    node<HTMLButtonElement>('.header button[aria-label="最小化"]').click();
    pill.click();
    expect(pause).toHaveBeenCalledTimes(2);
    assertPlaying(false);
    expect(node(".player").classList.contains("minimized")).toBe(true);
    pill.click();
    expect(play).toHaveBeenCalledTimes(2);
    assertPlaying(true);
    status.paused = true;
    media.dispatchEvent(new Event("pause"));
    assertPlaying(false);
    status.paused = false;
    media.dispatchEvent(new Event("playing"));
    assertPlaying(true);
    status.ended = true;
    media.dispatchEvent(new Event("ended"));
    assertPlaying(false);
    expect(unrelated.pause).not.toHaveBeenCalled();
    expect(unrelated.play).not.toHaveBeenCalled();
    expect(postMessage.mock.calls.filter(([message]) => message.type === "cmd")).toEqual([]);
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start-playback" }));
  });

  it("ページの位置と長さを即時同期し、クリックとキーでページ media だけをシークする", async () => {
    await mount(youtubeUrl);
    const { media, status } = mockYoutubeMedia();
    update({ current, position: 7, duration: 10 }, youtubePage);
    const progress = node<HTMLElement>(".progress");
    expect(progress.hidden).toBe(false);
    expect(progress.getAttribute("aria-valuemax")).toBe("120");
    expect(progress.getAttribute("aria-valuenow")).toBe("30");
    expect(node<HTMLElement>(".fill").style.transform).toBe("scaleX(0.25)");
    media.currentTime = 42;
    media.dispatchEvent(new Event("timeupdate"));
    expect(progress.getAttribute("aria-valuenow")).toBe("42");
    media.currentTime = 60;
    media.dispatchEvent(new Event("seeking"));
    expect(progress.getAttribute("aria-valuenow")).toBe("60");
    expect(node<HTMLElement>(".fill").style.transform).toBe("scaleX(0.5)");
    vi.spyOn(progress, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 200, 20));
    progress.dispatchEvent(new MouseEvent("click", { clientX: 160 }));
    expect(media.currentTime).toBe(90);
    expect(progress.getAttribute("aria-valuenow")).toBe("90");
    for (const [key, position] of [["ArrowLeft", 85], ["ArrowRight", 90], ["Home", 0], ["End", 120]] as const) {
      progress.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
      expect(media.currentTime).toBe(position);
      expect(progress.getAttribute("aria-valuenow")).toBe(String(position));
    }
    status.duration = 240;
    media.dispatchEvent(new Event("durationchange"));
    expect(progress.getAttribute("aria-valuemax")).toBe("240");
    status.seekable = false;
    media.dispatchEvent(new Event("progress"));
    expect(progress.hidden).toBe(false);
    expect(progress.getAttribute("aria-disabled")).toBe("true");
    expect(progress.tabIndex).toBe(-1);
    progress.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }));
    expect(media.currentTime).toBe(120);
    status.duration = Infinity;
    media.dispatchEvent(new Event("durationchange"));
    expect(progress.hidden).toBe(true);
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "cmd" }));
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start-playback" }));
  });

  it("別タブの動画を表示して経過時間を補間し、受信タブの media には触れずに操作を中継する", async () => {
    await mount("https://example.com/");
    const unrelated = mockMedia();
    const remote = { ...youtubePage, trackId: "external:video", pageTarget: "remote-target", remote: true as const,
      thumbnail: "data:image/jpeg;base64,AA==",
      artwork: "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg",
      media: { available: true as const, playing: true, position: 30, duration: 120, seekable: true, rate: 1, sampledAt: Date.now() } };
    update({ current }, remote);
    expect(node(".title").textContent).toBe(remote.title);
    expect(node(".artist").textContent).toBe(remote.artist);
    expect(node<HTMLImageElement>(".art img").src).toBe(remote.thumbnail);
    expect(node(".page-label").textContent).toBe("別のタブの YouTube で再生中");
    expect(node(".progress-time").textContent).toBe("0:30 / 2:00");
    const toggle = node<HTMLButtonElement>(".toggle");
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-label")).toBe("一時停止");
    expect(node<HTMLElement>(".controls .volume-control").hidden).toBe(true);
    expect(node<HTMLElement>(".playback-modes").hidden).toBe(true);
    expect(node<HTMLElement>(".source-tab").hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(node(".progress").getAttribute("aria-valuenow")).toBe("32");
    toggle.click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "page-command", pageTarget: "remote-target", cmd: "pause" });
    update({ current }, { ...remote, playing: false, media: { ...remote.media, playing: false, position: 32, sampledAt: Date.now() } });
    expect(node(".page-label").textContent).toBe("別のタブの YouTube で一時停止中");
    expect(toggle.getAttribute("aria-label")).toBe("再生");
    await vi.advanceTimersByTimeAsync(2000);
    expect(node(".progress").getAttribute("aria-valuenow")).toBe("32");
    toggle.click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "page-command", pageTarget: "remote-target", cmd: "play" });
    const progress = node<HTMLElement>(".progress");
    vi.spyOn(progress, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 200, 20));
    progress.dispatchEvent(new MouseEvent("click", { clientX: 160 }));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "page-command", pageTarget: "remote-target", cmd: "seek", value: 90 });
    progress.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true }));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "page-command", pageTarget: "remote-target", cmd: "seek", value: 37 });
    node<HTMLButtonElement>(".source-tab").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "page-command", pageTarget: "remote-target", cmd: "focus" });
    expect(unrelated.pause).not.toHaveBeenCalled();
    expect(unrelated.play).not.toHaveBeenCalled();
    expect(unrelated.media.currentTime).toBe(30);
    node<HTMLButtonElement>(".page-add").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page", pageTarget: "remote-target" }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true });
    node<HTMLButtonElement>(".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page", liked: true, pageTarget: "remote-target" }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true });
    sendMessage.mockResolvedValueOnce({ ok: true, playlists: [{ id: "list", name: "テスト", containsTrack: false }] });
    node<HTMLButtonElement>(".playlist-add").click();
    expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-list", page: true, trackId: remote.trackId, pageTarget: "remote-target" });
    await vi.advanceTimersByTimeAsync(0);
    node<HTMLInputElement>('.playlist-picker input[type="checkbox"]').click();
    expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add-page", id: "list", trackId: remote.trackId, pageTarget: "remote-target" });

    update({ current, playing: true }, null);
    expect(node(".title").textContent).toBe(current!.track.title);
    expect(node<HTMLElement>(".page-label").hidden).toBe(true);
    expect(node<HTMLElement>(".source-tab").hidden).toBe(true);
    expect(node<HTMLElement>(".progress-time").hidden).toBe(true);
    expect(node<HTMLElement>(".controls .volume-control").hidden).toBe(false);
    update({ current }, remote);
    update({ current }, { ...remote, thumbnail: undefined });
    expect(node<HTMLImageElement>(".art img").hasAttribute("src")).toBe(false);
    expect(node<HTMLImageElement>(".art img").hidden).toBe(true);
    update({ current }, null);
    expect(node(".title").textContent).toBe(current!.track.title);
    expect(node<HTMLElement>(".page-label").hidden).toBe(true);
  });

  it("再生元は非表示でも進行状況を報告し、対象曲・動画・media を検証して中継操作を実行する", async () => {
    await mount(youtubeUrl);
    const { media, status, play, pause, container } = mockYoutubeMedia();
    const localPage = { ...youtubePage, pageTarget: "source-target" };
    const metadata = { title: localPage.title, artist: localPage.artist, album: "" };
    const original = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
    Object.defineProperty(navigator, "mediaSession", { configurable: true, value: { metadata } });
    try {
      const call = (cmd: PageMediaCommand["cmd"], value?: number, pageTarget = "source-target", id = "dummy-extension") =>
        new Promise<PageMediaReply>(resolve => mediaCommand({ type: "page-media-command", cmd, value, pageTarget }, { id }, resolve));
      update({ overlayEnabled: false }, localPage);
      expect(postMessage).toHaveBeenLastCalledWith({ type: "page-media", pageTarget: "source-target",
        media: { available: true, playing: true, position: 30, duration: 120, seekable: true, rate: 1 } });
      postMessage.mockClear();
      media.currentTime = 31;
      media.dispatchEvent(new Event("timeupdate"));
      expect(postMessage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "page-media", media: expect.objectContaining({ position: 31 }) }));
      expect(await call("pause")).toMatchObject({ ok: true, media: { playing: false } });
      expect(pause).toHaveBeenCalledOnce();
      expect(await call("play")).toMatchObject({ ok: true, media: { playing: true } });
      expect(play).toHaveBeenCalledOnce();
      expect(await call("seek", 88)).toMatchObject({ ok: true, media: { position: 88 } });
      expect(media.currentTime).toBe(88);
      status.paused = true;
      media.dispatchEvent(new Event("pause"));
      expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "page-media", media: expect.objectContaining({ playing: false }) }));
      expect(await call("validate")).toMatchObject({ ok: true });
      expect(await call("pause", undefined, "wrong-target")).toEqual({ ok: false });
      const foreign = vi.fn();
      mediaCommand({ type: "page-media-command", cmd: "play", pageTarget: "source-target" }, { id: "other-extension" }, foreign);
      expect(foreign).not.toHaveBeenCalled();
      container.classList.add("ad-showing");
      expect(await call("play")).toEqual({ ok: false });
      container.classList.remove("ad-showing");
      metadata.title = "Changed Media Session";
      expect(await call("validate")).toEqual({ ok: false });
      metadata.title = localPage.title;
      history.pushState({}, "", "/watch?v=dummyVid002");
      expect(await call("seek", 10)).toEqual({ ok: false });
      expect(media.currentTime).toBe(88);
      expect(play).toHaveBeenCalledOnce();
      expect(pause).toHaveBeenCalledOnce();
    } finally {
      if (original) Object.defineProperty(navigator, "mediaSession", original);
      else Reflect.deleteProperty(navigator, "mediaSession");
    }
  });

  it("再生元の画像を小さい JPEG に変換し、外部 URL ではなく画像データを拡張内で送る", async () => {
    await mount(youtubeUrl);
    const localPage = { ...youtubePage, pageTarget: "art-target", artwork: "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg" };
    const original = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
    Object.defineProperty(navigator, "mediaSession", { configurable: true, value: { metadata: { title: localPage.title, artist: localPage.artist, album: "" } } });
    const loader = { crossOrigin: "", referrerPolicy: "", src: "", naturalWidth: 480, naturalHeight: 360, onload: undefined as (() => void) | undefined };
    vi.stubGlobal("Image", function () { return loader; });
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    const thumbnail = "data:image/jpeg;base64,AA==";
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(thumbnail);
    try {
      update({ overlayEnabled: false }, localPage);
      expect(loader.src).toBe(localPage.artwork);
      expect(loader.crossOrigin).toBe("anonymous");
      expect(loader.referrerPolicy).toBe("no-referrer");
      loader.onload!();
      expect(drawImage).toHaveBeenCalledWith(loader, 0, 0, 192, 144);
      expect(postMessage).toHaveBeenCalledWith({ type: "page-artwork", pageTarget: "art-target", thumbnail });
      expect(postMessage.mock.calls.filter(([message]) => message.type === "page-artwork")).toHaveLength(1);
      update({}, localPage);
      expect(node<HTMLImageElement>(".art img").src).toBe(thumbnail);
      expect(postMessage.mock.calls.filter(([message]) => message.type === "page-artwork")).toHaveLength(1);
    } finally {
      if (original) Object.defineProperty(navigator, "mediaSession", original);
      else Reflect.deleteProperty(navigator, "mediaSession");
    }
  });

  it.each([false, true])("拡張再生・所有タブではページ media ではなく拡張の操作・進行表示へ戻る（isPlayerTab=%s）", async owned => {
    await mount(youtubeUrl);
    const { media, status, pause, play } = mockYoutubeMedia();
    update({ current }, youtubePage);
    expect(node(".toggle").getAttribute("aria-pressed")).toBe("true");
    update({ current, playing: !owned, duration: 200, position: 25 }, youtubePage, { isPlayerTab: owned });
    const progress = node<HTMLElement>(".progress");
    expect(node(".toggle").getAttribute("aria-pressed")).toBe(String(!owned));
    expect(node(".pill .playback-button--primary").getAttribute("aria-pressed")).toBe(String(!owned));
    expect(node<HTMLElement>(".controls .volume-control").hidden).toBe(false);
    expect(node<HTMLButtonElement>('.controls button[aria-label="前へ"]').hidden).toBe(false);
    expect(progress.hidden).toBe(false);
    expect(progress.getAttribute("aria-disabled")).toBeNull();
    expect(progress.getAttribute("aria-valuemax")).toBe("200");
    expect(progress.getAttribute("aria-valuenow")).toBe("25");
    status.paused = !owned;
    media.currentTime = 100;
    media.dispatchEvent(new Event("timeupdate"));
    media.dispatchEvent(new Event(owned ? "play" : "pause"));
    expect(node(".toggle").getAttribute("aria-pressed")).toBe(String(!owned));
    expect(progress.getAttribute("aria-valuenow")).toBe("25");
    progress.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "seek", value: 200 });
    node<HTMLButtonElement>('.controls button[aria-label="次へ"]').click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "next", value: undefined });
    node<HTMLButtonElement>(".toggle").click();
    if (owned) expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "start-playback" }));
    else expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "toggle", value: undefined });
    expect(media.currentTime).toBe(100);
    expect(play).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });

  it("操作できない Spotify プレビューは page.playing に同期するが両ボタンとシークを無効にする", async () => {
    await mount();
    const progress = node<HTMLElement>(".progress");
    for (const playing of [true, false]) {
      update({ current, duration: 180, position: 50 }, { ...page, playing });
      for (const selector of [".toggle", ".pill .playback-button--primary"]) {
        const button = node<HTMLButtonElement>(selector);
        expect(button.getAttribute("aria-label")).toBe(playing ? "一時停止" : "再生");
        expect(button.getAttribute("aria-pressed")).toBe(String(playing));
        expect(button.disabled).toBe(true);
        button.click();
      }
      expect(progress.hidden).toBe(true);
      progress.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    }
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "cmd" }));
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start-playback" }));
  });

  it("YouTube の広告中・SPA遷移中は操作せず、動画要素の差し替え後はイベントで再同期する", async () => {
    await mount(youtubeUrl);
    const first = mockYoutubeMedia();
    update({ current }, youtubePage);
    const toggle = node<HTMLButtonElement>(".toggle");
    const progress = node<HTMLElement>(".progress");
    first.container.classList.add("ad-showing");
    // An ad could begin between the last render and a click.
    toggle.click();
    expect(first.pause).not.toHaveBeenCalled();
    first.media.dispatchEvent(new Event("timeupdate"));
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(progress.hidden).toBe(true);
    first.container.classList.remove("ad-showing");
    first.media.remove();
    const replacement = mockMedia("video", first.container);
    replacement.media.className = "html5-main-video";
    replacement.status.paused = true;
    replacement.media.dispatchEvent(new Event("loadedmetadata"));
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(progress.hidden).toBe(false);
    history.pushState({}, "", "/watch?v=dummyVid002");
    toggle.click();
    progress.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    expect(replacement.play).not.toHaveBeenCalled();
    expect(replacement.media.currentTime).toBe(30);
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "cmd" }));
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start-playback" }));
  });

  it("同じ document の一意な audio にも同期し、候補が複数なら操作しない", async () => {
    await mount();
    const audio = mockMedia("audio");
    update({}, page);
    const toggle = node<HTMLButtonElement>(".toggle");
    toggle.click();
    expect(audio.pause).toHaveBeenCalledOnce();
    const other = mockMedia("audio");
    other.media.dispatchEvent(new Event("play"));
    expect(toggle.disabled).toBe(true);
    expect(node<HTMLElement>(".progress").hidden).toBe(true);
    toggle.click();
    expect(audio.play).not.toHaveBeenCalled();
    expect(other.pause).not.toHaveBeenCalled();
  });

  it("YouTube タブの準備中は展開時も最小化時も待機を表示し、再生を重ねない", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current, playbackTarget: "tab", preparing: true }, null);
    expect(node<HTMLElement>(".notice").hidden).toBe(false);
    expect(node(".notice").textContent).toBe("YouTube を準備しています…");
    expect(node(".pill-title").textContent).toBe("YouTube を準備しています…");
    const toggle = node<HTMLButtonElement>(".controls .toggle");
    expect(toggle.disabled).toBe(true);
    toggle.click();
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start-playback" }));
    expect(node<HTMLButtonElement>(".pill .playback-button--primary").disabled).toBe(true);
    update({ current, playbackTarget: "tab", preparing: false, needsGesture: true }, null);
    expect(node(".notice").textContent).toContain("プレーヤーのタブを開いて");
    expect(toggle.disabled).toBe(false);
  });

  it("追加済みといいねの状態を反映し、解除も送信する", async () => {
    await mount();
    update({}, { ...page, inLibrary: true, liked: true });
    expect(node<HTMLButtonElement>(".page-add").disabled).toBe(true);
    expect(node(".page-add").getAttribute("aria-label")).toBe("追加済み");
    expect(node(".heart").getAttribute("aria-pressed")).toBe("true");
    node<HTMLButtonElement>(".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page", liked: false }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true, alreadyAdded: true });
    update({ current, playing: true }, { ...page, inLibrary: true, liked: true });
    expect(node<HTMLButtonElement>(".page-row button").disabled).toBe(true);
    expect(node(".page-row button:last-child").getAttribute("aria-pressed")).toBe("true");
    node<HTMLButtonElement>(".page-row button:last-child").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page", liked: false }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true, alreadyAdded: true });
    expect(node('.completion-snackbar[role="status"]').textContent).toBe("✓ 追加済みです");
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
    expect(add.getAttribute("aria-label")).toBe(`${label}を追加`);
    add.click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page-url" }));
    receive({ type: "overlay-result", ok: false, error: "取得失敗" });
    expect(node(".completion-snackbar").textContent).toBe("取得失敗");
  });

  it("Spotifyのhistory遷移を検知し、対象外URLでは追加を隠す", async () => {
    await mount(`https://open.spotify.com/track/${spotifyId}`);
    update({}, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    history.pushState({}, "", `/playlist/${spotifyId}`);
    await vi.advanceTimersByTimeAsync(500);
    expect(add.getAttribute("aria-label")).toBe("このプレイリストを追加");
    history.replaceState({}, "", `/album/${spotifyId}`);
    await vi.advanceTimersByTimeAsync(500);
    expect(add.getAttribute("aria-label")).toBe("このアルバムを追加");
    history.pushState({}, "", "/search");
    await vi.advanceTimersByTimeAsync(500);
    expect(add.hidden).toBe(true);
    history.replaceState({}, "", "/track/invalid");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(add.hidden).toBe(true);
  });

  it.each(["album", "playlist"])("Spotify %sの一括追加は検出中の曲に置き換えない", async kind => {
    await mount(`https://open.spotify.com/${kind}/${spotifyId}`);
    update({}, { ...page, inLibrary: true });
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    expect(add.disabled).toBe(false);
    add.click();
    expect(postMessage.mock.lastCall![0]).toMatchObject({ type: "add-page-url" });
  });

  it("URLの曲の追加成功を保持し、次の曲では登録状態を反映する", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current }, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    add.click();
    const requestId = postMessage.mock.lastCall![0].requestId;
    receive({ type: "overlay-result", requestId, ok: true });
    expect(add.getAttribute("aria-label")).toBe("追加済み");
    expect(add.disabled).toBe(true);
    update({ current, position: 10 }, null);
    await vi.advanceTimersByTimeAsync(9000);
    expect(add.getAttribute("aria-label")).toBe("追加済み");
    history.pushState({}, "", "/watch?v=dummyVid002");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(add.getAttribute("aria-label")).toBe("この曲を追加");
    update({ current }, null, { addedToLibrary: true, urlTrackId: "yt:dummyVid002" });
    expect(add.getAttribute("aria-label")).toBe("追加済み");
    update({ current }, null, { addedToLibrary: false, urlTrackId: "yt:dummyVid001" });
    expect(add.getAttribute("aria-label")).toBe("追加済み");
  });

  it("追加失敗をボタンの隣に表示して再試行でき、古い応答を次の曲に適用しない", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current }, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    add.click();
    const requestId = postMessage.mock.lastCall![0].requestId;
    receive({ type: "overlay-result", requestId, ok: false, error: "内部の失敗" });
    expect(add.nextElementSibling?.querySelector("span")?.textContent).toBe("追加できませんでした");
    expect(add.disabled).toBe(false);
    node<HTMLButtonElement>(".add-result button").click();
    const retryId = postMessage.mock.lastCall![0].requestId;
    expect(retryId).not.toBe(requestId);
    history.pushState({}, "", "/watch?v=dummyVid002");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    receive({ type: "overlay-result", requestId: retryId, ok: true });
    expect(add.getAttribute("aria-label")).toBe("この曲を追加");
    expect(node<HTMLElement>(".add-result").hidden).toBe(true);
    expect(node(".completion-snackbar").textContent).toBe("✓ 追加しました");
  });

  it("YouTubeの曲情報のキーが応答前に変わっても結果を表示し、次の曲のボタンは更新しない", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    const youtubePage = { ...page, site: "YouTube", youtubePageKey: "yt:dummyVid001" };
    update({}, youtubePage);
    node<HTMLButtonElement>(".page-add").click();
    const requestId = postMessage.mock.lastCall![0].requestId;
    expect(node(".add-result span").textContent).toBe("追加しています…");
    update({}, { ...youtubePage, title: "更新後の曲情報" });
    receive({ type: "overlay-result", requestId, ok: true });
    expect(node<HTMLElement>(".add-result").hidden).toBe(true);
    expect(node(".completion-snackbar").textContent).toBe("✓ 追加しました");
    await vi.advanceTimersByTimeAsync(500);
    expect(node<HTMLButtonElement>(".page-add").disabled).toBe(false);
    expect(node(".completion-snackbar").textContent).toBe("✓ 追加しました");
  });

  it.each([true, false])("YouTube再生タブへ変わって折りたたまれても追加結果をlive regionに表示する（ok=%s）", async ok => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current }, null);
    node<HTMLButtonElement>(".body > .add:not(.page-add)").click();
    const requestId = postMessage.mock.lastCall![0].requestId;
    node<HTMLButtonElement>(".header button").click();
    update({ current, playing: true }, null, { isPlayerTab: true });
    const toast = node<HTMLElement>('.completion-snackbar[role="status"][aria-live="polite"]');
    expect(toast.textContent).toBe("");
    receive(ok ? { type: "overlay-result", requestId, ok } : { type: "overlay-result", requestId, ok, error: "失敗" });
    expect(node(".player").classList.contains("minimized")).toBe(true);
    expect(node(".body").contains(toast)).toBe(false);
    expect(toast.textContent).toBe(ok ? "✓ 追加しました" : "追加できませんでした");
    expect(node<HTMLElement>(".add-result").hidden).toBe(true);
  });

  it("10秒応答がなければ失敗と再試行を表示し、再試行中に前の応答が到着しても待機を続ける", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current }, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    const retry = node<HTMLButtonElement>(".add-result button");
    add.click();
    const requestId = postMessage.mock.lastCall![0].requestId;
    expect(add.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(9999);
    expect(node(".add-result span").textContent).toBe("追加しています…");
    expect(retry.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(node(".completion-snackbar").textContent).toBe("追加できませんでした");
    expect(node(".add-result span").textContent).toBe("追加できませんでした");
    expect(retry.textContent).toBe("再試行");
    expect(retry.hidden).toBe(false);
    expect(add.disabled).toBe(false);
    retry.click();
    const retryId = postMessage.mock.lastCall![0].requestId;
    expect(retryId).not.toBe(requestId);
    receive({ type: "overlay-result", requestId, ok: true });
    expect(node(".add-result span").textContent).toBe("追加しています…");
    receive({ type: "overlay-result", requestId: retryId, ok: true, alreadyAdded: true });
    expect(node<HTMLElement>(".add-result").hidden).toBe(true);
    expect(node(".completion-snackbar").textContent).toBe("✓ 追加済みです");
  });

  it("追加の応答前にポートが切断されても失敗を通知して再試行できる", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current }, null);
    node<HTMLButtonElement>(".body > .add:not(.page-add)").click();
    const first = postMessage.mock.lastCall![0];
    disconnect();
    expect(node(".completion-snackbar").textContent).toBe("追加できませんでした");
    await vi.advanceTimersByTimeAsync(500);
    node<HTMLButtonElement>(".add-result button").click();
    expect(postMessage.mock.lastCall![0]).toEqual({ type: "add-current", requestId: first.requestId + 1 });
  });

  it("検出したページ曲の追加結果を保ち、同じURLのミックス曲変更でリセットする", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current, playing: true }, { ...page, site: "YouTube", trackId: "yt:dummyVid001", youtubePageKey: "yt:dummyVid001" });
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    add.click();
    expect(postMessage.mock.lastCall![0]).toMatchObject({ type: "add-page" });
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true });
    expect(add.getAttribute("aria-label")).toBe("追加済み");
    expect(node(".page-row button").getAttribute("aria-label")).toBe("追加済み");
    history.pushState({}, "", "/watch?v=dummyVid002");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(add.getAttribute("aria-label")).toBe("この曲を追加");
    update({ current, playing: true }, { ...page, site: "YouTube", trackId: "yt:dummyVid002", youtubePageKey: "yt:dummyVid002", inLibrary: false }, { addedToLibrary: true, urlTrackId: "yt:dummyVid002" });
    expect(add.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(add.getAttribute("aria-label")).toBe("この曲を追加");
    expect(add.disabled).toBe(false);
    node<HTMLButtonElement>(".page-row button").click();
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: false, error: "失敗" });
    expect(node(".page-row").nextElementSibling?.querySelector("span")?.textContent).toBe("追加できませんでした");
    update({ current, playing: true }, { ...page, site: "YouTube", trackId: "yt:dummyVid003", youtubePageKey: "yt:dummyVid002", inLibrary: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(add.getAttribute("aria-label")).toBe("追加済み");
    expect(node<HTMLElement>(".add-result").hidden).toBe(true);
  });

  it.each([false, true])("非音楽のYouTube動画もタイトル・投稿者を表示して手動操作できる（TC再生中=%s）", async playing => {
    await mount("https://www.youtube.com/watch?v=dummyVid002");
    const video = { ...page, site: "YouTube", title: "ファン投稿のBGM", artist: "投稿者名",
      trackId: "ext:fan-bgm", youtubePageKey: "yt:dummyVid002" };
    update({ current, playing }, video, { urlTrackId: video.youtubePageKey });
    if (playing) {
      expect(node(".title").textContent).toBe(current!.track.title);
      expect(node<HTMLElement>(".page-row").hidden).toBe(false);
      expect(node(".page-row span").textContent).toBe("YouTube で再生中: ファン投稿のBGM — 投稿者名");
    } else {
      expect(node(".title").textContent).toBe(video.title);
      expect(node(".artist").textContent).toBe(video.artist);
      expect(node(".page-label").textContent).toBe("YouTube で再生中");
      expect(node<HTMLElement>(".page-label").hidden).toBe(false);
    }
    const add = node<HTMLButtonElement>(playing ? ".page-row button" : ".page-add");
    expect(add.disabled).toBe(false);
    expect(add.hidden).toBe(false);
    if (!playing) expect(add.getAttribute("aria-label")).toBe("この曲を追加");
    // The page song's buttons replace the URL-based ones; the same actions are not shown twice.
    expect(node<HTMLElement>(".body > .add:not(.page-add)").hidden).toBe(true);
    expect(node<HTMLElement>(".url-playlist-add").hidden).toBe(true);
    add.click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page" }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true });
    node<HTMLButtonElement>(playing ? ".page-row button:last-child" : ".heart").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page", liked: true }));
    receive({ type: "overlay-result", requestId: postMessage.mock.lastCall![0].requestId, ok: true });
    const playlist = node<HTMLButtonElement>(playing ? ".page-playlist-add" : ".playlist-add");
    expect(playlist.hidden).toBe(false);
    sendMessage.mockResolvedValueOnce({ ok: true, playlists: [] });
    playlist.click();
    expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-list", page: true, trackId: video.trackId });
  });

  it("shows and enables manual addition of the new page video after ownership is released", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current, playing: true }, null, { isPlayerTab: true, urlTrackId: "yt:dummyVid001" });
    expect(node(".title").textContent).toBe(current!.track.title);
    expect(node<HTMLButtonElement>(".add").hidden).toBe(true);
    history.pushState({}, "", "/watch?v=okjnCrkO05A&list=RDokjnCrkO05A&start_radio=1");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    const video = { ...page, site: "YouTube", title: "Related video", artist: "Uploader",
      trackId: "ext:related", youtubePageKey: "yt:okjnCrkO05A" };
    update({ current, playing: false, preparing: false, needsGesture: false, playerTabOpen: false }, video,
      { isPlayerTab: false, urlTrackId: video.youtubePageKey });
    await vi.advanceTimersByTimeAsync(500);
    expect(node(".title").textContent).toBe(video.title);
    expect(node(".artist").textContent).toBe(video.artist);
    expect(node(".page-label").textContent).toBe("YouTube で再生中");
    const add = node<HTMLButtonElement>(".page-add");
    expect(add.hidden).toBe(false);
    expect(add.disabled).toBe(false);
    add.click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page" }));
  });

  it("YouTube SPA: 旧URLの遅延状態を新URLに適用せず、非音楽動画のプレビュー・追加状態・画像を更新する", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    const first = { ...page, site: "YouTube", trackId: "ext:a", youtubePageKey: "yt:dummyVid001",
      artwork: "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg", inLibrary: true };
    const next = { ...first, trackId: "ext:b", title: "Next video", artist: "Channel", youtubePageKey: "yt:dummyVid002",
      artwork: "https://i.ytimg.com/vi/dummyVid002/hqdefault.jpg", inLibrary: false };
    const firstStatus = { addedToLibrary: true, urlTrackId: first.youtubePageKey };
    update({}, first, firstStatus);
    const image = node<HTMLImageElement>(".art img");
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    expect(node(".title").textContent).toBe(first.title);
    expect(image.getAttribute("src")).toBe(first.artwork);
    expect(add.getAttribute("aria-label")).toBe("追加済み");
    history.pushState({}, "", "/watch?v=dummyVid002");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(node<HTMLElement>(".page-add").hidden).toBe(true);
    expect(add.getAttribute("aria-label")).toBe("この曲を追加");
    expect(image.hasAttribute("src")).toBe(false);
    // A port message computed for A can arrive after pushState.
    update({}, first, firstStatus);
    expect(add.getAttribute("aria-label")).toBe("この曲を追加");
    expect(node<HTMLElement>(".page-add").hidden).toBe(true);
    update({}, next, { addedToLibrary: false, urlTrackId: next.youtubePageKey });
    await vi.advanceTimersByTimeAsync(500);
    expect(node(".title").textContent).toBe(next.title);
    expect(node(".artist").textContent).toBe(next.artist);
    expect(image.getAttribute("src")).toBe(next.artwork);
    expect(image.hidden).toBe(false);
    expect(node(".page-add").getAttribute("aria-label")).toBe("この曲を追加");
    expect(node<HTMLButtonElement>(".page-add").disabled).toBe(false);
    // Even a late clear for the old URL must not erase B.
    update({}, null, firstStatus);
    await vi.advanceTimersByTimeAsync(500);
    expect(node(".title").textContent).toBe(next.title);
    node<HTMLButtonElement>(".page-add").click();
    expect(postMessage.mock.lastCall![0]).toMatchObject({ type: "add-page" });
  });

  it("画像のない次の曲では前の画像の src を残さない", async () => {
    await mount();
    update({}, { ...page, trackId: "ext:a", artwork: "https://i.scdn.co/image/dummy" });
    const image = node<HTMLImageElement>(".art img");
    update({}, { ...page, trackId: "ext:b", title: "Next" });
    await vi.advanceTimersByTimeAsync(500);
    expect(node(".title").textContent).toBe("Next");
    expect(image.hidden).toBe(true);
    expect(image.hasAttribute("src")).toBe(false);
  });

  it("YouTube視聴ページの追加と最小化を維持し、再生タブではページ操作を隠す", async () => {
    await mount("https://www.youtube.com/watch?v=dummyVid001");
    update({ current }, null);
    const add = node<HTMLButtonElement>(".body > .add:not(.page-add)");
    expect(add.hidden).toBe(false);
    add.click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-current" }));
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
    header.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 90, clientY: 110 }));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-ui", overlayUi: { x: 90, y: 110, minimized: false }, requestId: 1 });
    update({}, null);
    await vi.advanceTimersByTimeAsync(500);
    expect(node<HTMLElement>(".track").hidden).toBe(true);
    expect(node<HTMLElement>(".page-add").hidden).toBe(true);
    expect(node<HTMLElement>(".empty").hidden).toBe(false);
    update({ overlayEnabled: false });
    finishAnimations();
    expect((document.querySelector("[data-tc-jukebox-player]") as HTMLElement).style.display).toBe("none");
  });

  it("最小化表示を4px動かすとドラッグになり、クリックで展開せず位置を保存する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const pill = node<HTMLElement>(".pill");
    pointer(pill, "pointerdown", 110, 130);
    pointer(pill, "pointermove", 114, 130);
    flushFrame();
    const host = document.querySelector<HTMLElement>("[data-tc-jukebox-player]")!;
    expect(host.style.left).toBe("100px");
    expect(host.style.transform).toContain("translate3d");
    expect(pill.setPointerCapture).toHaveBeenCalledWith(1);
    pointer(pill, "pointerup", 114, 130);
    pill.click();
    expect(node(".player").classList.contains("minimized")).toBe(true);
    expect(savedUi()).toEqual({ x: 104, y: 120, minimized: true });
    expect(host.style.transform).toBe("");
  });

  it("最小化表示の移動が4px未満ならクリックで展開する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const pill = node<HTMLElement>(".pill");
    pointer(pill, "pointerdown", 110, 130);
    pointer(pill, "pointermove", 113, 130);
    pointer(pill, "pointerup", 113, 130);
    pill.click();
    expect(node(".player").classList.contains("minimized")).toBe(false);
    expect(savedUi()).toEqual({ x: 100, y: 120, minimized: false });
  });

  it.each([false, true])("ドラッグ中の複数の追加結果を位置へ反映せず、終了時に一度補正する（reduced-motion=%s）", async reduced => {
    reducedMotion = reduced;
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const pill = node<HTMLElement>(".pill");
    const player = node<HTMLElement>(".player");
    const host = document.querySelector<HTMLElement>("[data-tc-jukebox-player]")!;
    pointer(pill, "pointerdown", 110, 130);
    pointer(pill, "pointermove", innerWidth + 100, innerHeight + 100);
    flushFrame();
    const draggedStyle = [host.style.left, host.style.top, host.style.transform];
    animateElement.mockClear();
    postMessage.mockClear();

    receive({ type: "overlay-result", ok: true });
    receive({ type: "overlay-result", ok: false, error: "ダミーの追加エラー" });
    expect(node(".completion-snackbar").textContent).toBe("");
    expect([host.style.left, host.style.top, host.style.transform]).toEqual(draggedStyle);
    expect(animateElement).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();

    pointer(pill, "pointermove", innerWidth + 120, innerHeight + 120);
    flushFrame();
    const maxX = innerWidth - 318 - 12;
    const maxY = innerHeight - 52 - 12;
    expect(host.style.left).toBe(reduced ? `${maxX}px` : "100px");
    if (reduced) expect(host.style.transform).toBe("");
    else {
      const [dx, dy] = host.style.transform.match(/-?[\d.]+(?=px)/g)!.map(Number);
      expect(100 + dx).toBeGreaterThan(maxX);
      expect(100 + dx).toBeLessThan(maxX + 24);
      expect(120 + dy).toBeGreaterThan(maxY);
      expect(120 + dy).toBeLessThan(maxY + 24);
    }
    pointer(pill, "pointerup", innerWidth + 120, innerHeight + 120);
    expect(node(".completion-snackbar").textContent).toBe("ダミーの追加エラー");
    expect(savedUi()).toEqual({ x: innerWidth - 318 - 12, y: innerHeight - 52 - 12, minimized: true });
    if (!reduced) {
      await vi.advanceTimersByTimeAsync(500);
      flushFrame();
    }
    expect(host.style.transform).toBe("");
    expect(animateElement.mock.contexts.filter(target => target === host)).toHaveLength(0);
    expect(animateElement.mock.contexts.filter(target => target === player)).toHaveLength(0);
    expect(postMessage.mock.calls.filter(([message]) => message.type === "overlay-ui")).toHaveLength(1);
  });

  it("ドラッグ閾値未満で受信した追加結果はポインターを離してから8秒表示する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const pill = node<HTMLElement>(".pill");
    pointer(pill, "pointerdown", 110, 130);
    animateElement.mockClear();
    receive({ type: "overlay-result", ok: true });
    expect(animateElement).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8500);
    expect(node(".completion-snackbar").textContent).toBe("");
    pointer(pill, "pointerup", 110, 130);
    expect(animateElement.mock.contexts.filter(target => target === node(".completion-snackbar"))).toHaveLength(1);
    expect(node(".completion-snackbar").textContent).toBe("✓ 追加しました");
    expect(savedUi()).toBeUndefined();
    pill.click();
    expect(node(".player").classList.contains("minimized")).toBe(false);
    await vi.advanceTimersByTimeAsync(7999);
    expect(node(".completion-snackbar").textContent).toBe("✓ 追加しました");
    await vi.advanceTimersByTimeAsync(1);
    expect(node(".completion-snackbar").textContent).toBe("");
  });

  it("退出中のページ行のクローンをTab順から外し、元の行の操作を保つ", async () => {
    await mount();
    update({ current, playing: true });
    const buttons = [...node(".page-row").querySelectorAll("button")];
    expect(buttons.every(button => button.tabIndex === 0)).toBe(true);
    update({ current, playing: true }, null);
    await vi.advanceTimersByTimeAsync(500);
    const outgoing = node<HTMLElement>(".row-old");
    expect(outgoing.getAttribute("aria-hidden")).toBe("true");
    expect(outgoing.hasAttribute("inert")).toBe(true);
    const clonedButtons = [...outgoing.querySelectorAll("button")];
    expect(clonedButtons).toHaveLength(2);
    expect(clonedButtons.every(button => button.tabIndex === -1)).toBe(true);
    expect(buttons.every(button => button.tabIndex === 0)).toBe(true);
    update({ current, playing: true });
    await vi.advanceTimersByTimeAsync(500);
    node<HTMLButtonElement>(".page-row:not(.row-old) button").click();
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "add-page" }));
  });

  it.each([
    ["ArrowLeft", 84, 120], ["ArrowRight", 116, 120],
    ["ArrowUp", 100, 104], ["ArrowDown", 100, 136],
  ])("最小化表示で%sを押すと16px移動して保存する", async (key, x, y) => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    node(".pill-title").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(savedUi()).toEqual({ x, y, minimized: true });
  });

  it("最小化表示では曲名のボタンで展開でき、各操作ボタンを独立して公開する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const expand = node<HTMLButtonElement>('button[aria-label="ミニプレーヤーを展開"]');
    expect(node(".pill").hasAttribute("role")).toBe(false);
    expect(expand.querySelector("button")).toBeNull();
    expand.click();
    expect(node(".player").classList.contains("minimized")).toBe(false);
    expect(savedUi()?.minimized).toBe(false);
  });

  it("画面外へドラッグして離すと端から12pxの位置へ補正して保存する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const pill = node<HTMLElement>(".pill");
    pointer(pill, "pointerdown", 110, 130);
    pointer(pill, "pointermove", innerWidth + 100, innerHeight + 100);
    flushFrame();
    pointer(pill, "pointerup", innerWidth + 100, innerHeight + 100);
    expect(savedUi()).toEqual({ x: innerWidth - 318 - 12, y: innerHeight - 52 - 12, minimized: true });
  });

  it("リサイズ時に画面外となった位置を12pxの余白で補正する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 600, y: 600, minimized: true } });
    vi.stubGlobal("innerWidth", 700);
    vi.stubGlobal("innerHeight", 500);
    window.dispatchEvent(new Event("resize"));
    expect(savedUi()).toEqual({ x: 370, y: 436, minimized: true });
  });

  it("最小化中に移動した位置を展開後も共有する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    node(".pill-title").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    node<HTMLElement>(".pill").click();
    expect(savedUi()).toEqual({ x: 116, y: 120, minimized: false });
  });

  it("reduced-motionでは開閉や位置補正に移動・拡縮のアニメーションを付けない", async () => {
    reducedMotion = true;
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: false } });
    node<HTMLButtonElement>(".header button").click();
    node<HTMLElement>(".pill").click();
    vi.stubGlobal("innerHeight", 400);
    window.dispatchEvent(new Event("resize"));
    flushFrame();
    const host = document.querySelector<HTMLElement>("[data-tc-jukebox-player]")!;
    expect(host.style.transform).toBe("");
    expect(node<HTMLElement>(".player").style.transform).toBe("");
    expect(node(".player").className).not.toMatch(/entering|animating|transitioning|dragging/);
    for (const [keyframes, options] of animateElement.mock.calls) {
      for (const frame of keyframes as Keyframe[]) expect(frame.transform).toBeUndefined();
      expect((options as KeyframeAnimationOptions).duration).toBeLessThanOrEqual(80);
    }
  });

  it("reduced-motionでも最小化表示をtransformなしでドラッグして保存する", async () => {
    reducedMotion = true;
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const pill = node<HTMLElement>(".pill");
    pointer(pill, "pointerdown", 110, 130);
    pointer(pill, "pointermove", 150, 160);
    flushFrame();
    const host = document.querySelector<HTMLElement>("[data-tc-jukebox-player]")!;
    expect(host.style.transform).toBe("");
    expect(host.style.left).toBe("140px");
    expect(host.style.top).toBe("150px");
    pointer(pill, "pointerup", 150, 160);
    expect(savedUi()).toEqual({ x: 140, y: 150, minimized: true });
  });

  it("アニメーション途中に開閉を連打しても最後の最小化状態を保つ", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: false } });
    for (let index = 0; index < 4; index++) {
      node<HTMLButtonElement>(".header button").click();
      node<HTMLElement>(".pill").click();
    }
    node<HTMLButtonElement>(".header button").click();
    await vi.advanceTimersByTimeAsync(1000);
    flushFrame();
    for (const animation of animateElement.mock.results.map(call => call.value)) animation.onfinish?.();
    expect(node(".player").classList.contains("minimized")).toBe(true);
    expect(savedUi()?.minimized).toBe(true);
    expect(node(".pill-title").tagName).toBe("BUTTON");
  });

  it("保存の応答を待つ間に古い状態が届いても最後の開閉操作を保つ", async () => {
    await mount();
    const previous = { x: 100, y: 120, minimized: false };
    update({}, page, { overlayUi: previous });
    node<HTMLButtonElement>(".header button").click();
    update({}, page, { overlayUi: previous });
    expect(node(".player").classList.contains("minimized")).toBe(true);
    expect(savedUi()?.minimized).toBe(true);
  });

  it("同じ最小化状態に戻る連打で古い保存応答が順に届いても振動しない", async () => {
    await mount();
    const expanded = { x: 50, y: 50, minimized: false };
    update({}, page, { overlayUi: expanded });
    const minimize = node<HTMLButtonElement>(".header button");
    minimize.click();
    node<HTMLElement>(".pill").click();
    minimize.click();
    const saves = postMessage.mock.calls.map(([message]) => message).filter(message => message.type === "overlay-ui");
    expect(saves.map(message => message.overlayUi)).toEqual([
      { ...expanded, minimized: true }, expanded, { ...expanded, minimized: true },
    ]);

    expect(saves.map(message => message.requestId)).toEqual([1, 2, 3]);
    for (const { overlayUi, requestId } of saves) {
      receive({ type: "overlay-ui-saved", requestId });
      update({}, page, { overlayUi });
      expect(node(".player").classList.contains("minimized")).toBe(true);
    }

    update({}, page, { overlayUi: expanded });
    expect(node(".player").classList.contains("minimized")).toBe(false);
  });

  it("件数の回転中も読み上げとスライダー値を即座に最終値へ更新する", async () => {
    await mount();
    update({ current, playing: true, position: 30, duration: 120, network: "online", nearbyPeers: 2 }, null);
    update({ current: { ...current!, likedBy: 9 }, playing: false, position: 48, duration: 120, network: "online", nearbyPeers: 12 }, null);
    expect(node(".likes .motion-count-value").textContent).toBe("9人のピアがいいね");
    expect(node(".peer-info .motion-count-value").textContent).toBe("近くのピア：12人");
    expect(node(".progress").getAttribute("aria-valuenow")).toBe("48");
    expect(node(".progress").getAttribute("aria-valuemax")).toBe("120");
    expect(node(".likes .motion-count-display").getAttribute("aria-hidden")).toBe("true");
  });

  it("再接続時は応答待ちの最新の位置と通番を再送する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 50, y: 50, minimized: true } });
    const expand = node(".pill-title");
    const move = () => expand.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    move();
    disconnect();
    move();
    await vi.advanceTimersByTimeAsync(500);
    expect(postMessage).toHaveBeenLastCalledWith({
      type: "overlay-ui", overlayUi: { x: 82, y: 50, minimized: true }, requestId: 2,
    });
  });
});
