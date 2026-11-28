// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayOutbound, OverlayState, PlayerView } from "../src/shared/messages";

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
      runtime: { id: "dummy-extension", sendMessage, getURL: (path: string) => `chrome-extension://dummy-extension/${path}`, connect: vi.fn(() => ({
        postMessage,
        onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
        onDisconnect: { addListener: (listener: () => void) => { disconnect = listener; } },
      })) },
      storage: { local: { get: vi.fn(async () => ({})) }, onChanged: { addListener: vi.fn() } },
    });
  });

  afterEach(() => {
    for (const [type, listener] of windowListeners) window.removeEventListener(type, listener);
    for (const [type, listener] of documentListeners) document.removeEventListener(type, listener);
    document.querySelector("[data-tc-jukebox-player]")?.remove();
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

  it("requests opening the side panel immediately from the content click", async () => {
    await mount();
    update({ current, output: "embed", needsGesture: true }, null);
    node<HTMLButtonElement>(".open-panel").click();
    expect(sendMessage).toHaveBeenCalledWith({ type: "open-player-panel" });
    expect(node(".notice").textContent).toContain("サイドパネルの ▶ 再生");
  });

  it("ignores synthetic clicks on the consent button (page scripts cannot enable in-page playback)", async () => {
    await mount("https://example.test/");
    update({ current }, null, { inPagePlayback: "off" });
    node<HTMLButtonElement>(".enable-in-page").click();
    node<HTMLButtonElement>('[role="dialog"] button:last-child').click();
    node<HTMLButtonElement>('[role="dialog"] button:last-child').dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    expect(postMessage.mock.calls.some(([message]) => message.type === "overlay-play")).toBe(false);
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("defaults to panel playback and waits for explicit consent before requesting page playback", async () => {
    await mount("https://example.test/");
    // happy-dom の click() は isTrusted=false なので、利用者の本物のクリックとして扱う
    vi.spyOn((await import("../src/shared/in-page-consent")).consentInput, "isTrusted").mockReturnValue(true);
    update({ current }, null, { inPagePlayback: "off" });
    expect(node<HTMLElement>(".play-here").hidden).toBe(true);
    node<HTMLButtonElement>(".toggle").click();
    expect(sendMessage).toHaveBeenCalledWith({ type: "open-player-panel", play: true });
    expect(postMessage.mock.calls.some(([message]) => message.type === "overlay-play")).toBe(false);
    node<HTMLButtonElement>(".enable-in-page").click();
    expect(node('[role="dialog"]').textContent).toContain("見ているページのドメイン (例: example.com) が YouTube に伝わる場合があります。");
    expect(postMessage.mock.calls.some(([message]) => message.type === "overlay-play")).toBe(false);
    node<HTMLButtonElement>('[role="dialog"] button').click();
    await Promise.resolve();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(postMessage.mock.calls.some(([message]) => message.type === "overlay-play")).toBe(false);
    node<HTMLButtonElement>(".enable-in-page").click();
    node<HTMLButtonElement>('[role="dialog"] button:last-child').click();
    await Promise.resolve();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-play", consent: true });
    update({ current }, null, { inPagePlayback: "on" });
    expect(node<HTMLElement>(".play-here").hidden).toBe(false);
    expect(node<HTMLElement>(".enable-in-page").hidden).toBe(true);
    update({ current }, null, { inPagePlayback: "off" });
    expect(node<HTMLElement>(".play-here").hidden).toBe(true);
  });

  it("reports initial and changed document visibility through the overlay port", async () => {
    await mount();
    expect(postMessage).toHaveBeenCalledWith({ type: "overlay-visibility", visible: document.visibilityState === "visible" });
    update();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-visibility", visible: false });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-visibility", visible: true });
  });

  it("keeps other tabs as remotes and only mounts the extension frame in the selected tab", async () => {
    await mount("https://example.test/");
    update({ current, playing: true, output: "overlay" }, null);
    expect(root.querySelector("iframe")).toBeNull();
    node<HTMLButtonElement>(".play-here").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-play" });
    update({ current, playing: true, output: "overlay" }, null, { overlayPlayback: { key: "fixture", ready: true } });
    const frame = node<HTMLIFrameElement>(".overlay-video iframe");
    expect(frame.dataset.testSrc).toBe("chrome-extension://dummy-extension/embed-frame.html#fixture");
    expect(frame.referrerPolicy).toBe("no-referrer");
    expect(node<HTMLElement>(".play-here").hidden).toBe(true);
    update({ current, playing: true, output: "embed", panelOpen: true }, null);
    expect(node<HTMLElement>(".play-here").hidden).toBe(true);
    expect(root.querySelector("iframe")).toBeNull();
    update({ current, output: "embed", panelOpen: false }, null);
    expect(node<HTMLElement>(".play-here").hidden).toBe(false);
  });

  it("keeps the same 200×200 tile during minimized playback and disables frame input during drag", async () => {
    await mount();
    update({ current, playing: true, output: "overlay" }, null, { overlayPlayback: { key: "fixture", ready: true } });
    const region = node(".overlay-video");
    const frame = node<HTMLIFrameElement>(".overlay-video iframe");
    expect(getComputedStyle(region).minWidth).toBe("240px");
    expect(getComputedStyle(region).height).toBe("200px");
    node<HTMLButtonElement>('.header button[aria-label="最小化"]').click();
    expect(root.querySelector(".minimized iframe")).toBe(frame);
    expect(getComputedStyle(region).width).toBe("200px");
    expect(getComputedStyle(region).height).toBe("200px");
    const pill = node(".pill");
    pointer(pill, "pointerdown", 560, 430);
    pointer(pill, "pointermove", 530, 400);
    flushFrame();
    expect(getComputedStyle(frame).pointerEvents).toBe("none");
    pointer(pill, "pointerup", 530, 400);
    expect(getComputedStyle(frame).pointerEvents).not.toBe("none");
  });

  it("pauses and hides the tile on request, then shows it when playback resumes", async () => {
    await mount();
    const overlayPlayback = { key: "fixture", ready: true, wantsPlay: true, playRequest: 1 };
    update({ current, playing: true, output: "overlay" }, null, { overlayPlayback });
    node<HTMLButtonElement>(".pause-minimize").click();
    expect(postMessage).toHaveBeenCalledWith({ type: "overlay-pause" });
    expect(node<HTMLElement>(".overlay-video").hidden).toBe(true);
    update({ current, output: "overlay" }, null, { overlayPlayback: { ...overlayPlayback, wantsPlay: false } });
    expect(node<HTMLElement>(".overlay-video").hidden).toBe(true);
    update({ current, playing: true, output: "overlay" }, null, { overlayPlayback });
    expect(node<HTMLElement>(".overlay-video").hidden).toBe(true);
    update({ current, output: "overlay" }, null, { overlayPlayback: { ...overlayPlayback, playRequest: 2 } });
    expect(node<HTMLElement>(".overlay-video").hidden).toBe(false);
  });

  it("requires the extension's ready acknowledgement and offers the side panel when CSP blocks the frame", async () => {
    await mount();
    update({ current, output: "overlay" }, null, { overlayPlayback: { key: "fixture" } });
    node(".overlay-video iframe").dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-unavailable", key: "fixture" });
    expect(root.querySelector("iframe")).toBeNull();
    expect(node<HTMLElement>(".video-actions").hidden).toBe(false);
    expect(node(".video-notice").textContent).toBe("このページでは再生できません。");
    node<HTMLButtonElement>(".video-panel").click();
    expect(sendMessage).toHaveBeenCalledWith({ type: "open-player-panel" });
  });

  it("offers a resume control and stops the owned frame when closing the mini-player", async () => {
    await mount();
    update({ current, output: "overlay", needsGesture: true }, null, { overlayPlayback: { key: "fixture", ready: true } });
    expect(node<HTMLElement>(".video-resume").hidden).toBe(false);
    node<HTMLButtonElement>(".video-resume").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "cmd", cmd: "toggle", value: undefined });
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このタブで閉じる").click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    expect(postMessage).toHaveBeenCalledWith({ type: "overlay-close" });
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-hide", scope: "tab" });
    expect(root.querySelector("iframe")).toBeNull();
  });

  function update(state: Partial<PlayerView> = {}, pageState: OverlayState["page"] | null = page, extra: Partial<OverlayState> = {}): void {
    receive({ type: "state", state: { ...baseState, ...state }, siteHidden: false, inPagePlayback: "on", page: pageState ?? undefined, ...extra });
  }

  function node<T extends Element = HTMLElement>(selector: string): T {
    const found = root.querySelector<T>(selector);
    expect(found, selector).not.toBeNull();
    return found!;
  }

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

  function menuChoice(label: string): HTMLButtonElement {
    const choice = [...node('[role="menu"]').querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === label);
    expect(choice, label).toBeDefined();
    return choice!;
  }

  function finishAnimations(): void {
    for (const animation of animateElement.mock.results.map(call => call.value)) animation?.onfinish?.();
  }

  function undoButton(): HTMLButtonElement {
    const undo = [...root.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "元に戻す");
    expect(undo).toBeDefined();
    return undo!;
  }

  it("ヘッダーの閉じるボタンで3択メニューを開く", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    expect(node<HTMLElement>('[role="menu"]').hidden).toBe(false);
    expect([...node('[role="menu"]').querySelectorAll("button")].map(button => button.textContent)).toEqual([
      "このタブで閉じる", "このサイトでは表示しない", "すべてのサイトで表示しない",
    ]);
  });

  it("Escでメニューを閉じ、閉じるボタンにフォーカスを戻す", async () => {
    await mount();
    update();
    const close = node<HTMLButtonElement>('.header button[aria-label="閉じる"]');
    close.click();
    menuChoice("このタブで閉じる").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    expect(node<HTMLElement>('[role="menu"]').hidden).toBe(true);
    expect(root.activeElement).toBe(close);
  });

  it("メニュー外のクリックでメニューを閉じる", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    expect(node<HTMLElement>('[role="menu"]').hidden).toBe(true);
  });

  it("矢印とHome・Endでメニュー項目のフォーカスを移動する", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    const first = menuChoice("このタブで閉じる");
    const last = menuChoice("すべてのサイトで表示しない");
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(root.activeElement).toBe(menuChoice("このサイトでは表示しない"));
    root.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(root.activeElement).toBe(last);
    last.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(root.activeElement).toBe(first);
  });

  it("このタブだけ閉じる状態を保存し、状態更新後も非表示を保つ", async () => {
    await mount();
    update({ current, playing: true });
    postMessage.mockClear();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このタブで閉じる").click();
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
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このタブで閉じる").click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    finishAnimations();
    expect(undoButton().parentElement?.textContent).toContain("ミニプレーヤーを閉じました");
    undoButton().click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-unhide", scope: "tab" });
    receive({ type: "overlay-visibility-result", request: "overlay-unhide", scope: "tab", ok: true, changed: true });
    expect(node<HTMLElement>(".player").hidden).toBe(false);
  });

  it("閉じたトーストは4秒後に消える", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このタブで閉じる").click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    const toast = undoButton().parentElement!;
    expect(toast.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(3999);
    expect(toast.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(toast.hidden).toBe(true);
  });

  it.each([
    ["site", "このサイトでは表示しない"], ["all", "すべてのサイトで表示しない"],
  ] as const)("%sの非表示を依頼し、保存成功後に取り消しを依頼する", async (scope, label) => {
    await mount();
    update({ current, playing: true });
    postMessage.mockClear();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice(label).click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-hide", scope });
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope, ok: true, host: "open.spotify.com", changed: true, undoToken: "dummy-undo-token" });
    update({ current, playing: true, overlayEnabled: scope !== "all" }, page, { siteHidden: scope === "site" });
    finishAnimations();
    expect(node<HTMLElement>(".player").hidden).toBe(true);
    undoButton().click();
    // 取り消し要求には、非表示の成功応答で受け取った操作トークンをそのまま付ける (古いトーストが新しい非表示を解除しないため)
    expect(postMessage).toHaveBeenLastCalledWith(scope === "site"
      ? { type: "overlay-unhide", scope, host: "open.spotify.com", undoToken: "dummy-undo-token" }
      : { type: "overlay-unhide", scope, undoToken: "dummy-undo-token" });
    expect(postMessage.mock.calls.some(([message]) => message.type === "cmd")).toBe(false);
    receive({ type: "overlay-visibility-result", request: "overlay-unhide", scope, ok: true, host: "open.spotify.com", changed: true });
    update({ current, playing: true }, page, { siteHidden: false });
    expect(node<HTMLElement>(".player").hidden).toBe(false);
  });

  it("非表示の保存に失敗したときはプレーヤーを再表示する", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このサイトでは表示しない").click();
    finishAnimations();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "site", ok: false, error: "ダミーの保存エラー" });
    expect(node<HTMLElement>(".player").hidden).toBe(false);
    expect(root.textContent).toContain("ダミーの保存エラー");
  });

  it("非表示の応答前に切断されても再接続後にやり直せる", async () => {
    await mount();
    update();
    const close = node<HTMLButtonElement>('.header button[aria-label="閉じる"]');
    close.click();
    menuChoice("このサイトでは表示しない").click();
    expect(node(".player").hasAttribute("inert")).toBe(true);
    disconnect();
    expect(node(".player").hasAttribute("inert")).toBe(false);
    vi.advanceTimersByTime(500);
    postMessage.mockClear();
    close.click();
    menuChoice("このサイトでは表示しない").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-hide", scope: "site" });
  });

  it("ブラウザーのキャッシュから復元したページでもタブの非表示状態を受け取る", async () => {
    await mount();
    update();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このタブで閉じる").click();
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
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このタブで閉じる").click();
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
    const close = node<HTMLButtonElement>('.pill button[aria-label="閉じる"]');
    const pill = node<HTMLElement>(".pill");
    pill.setPointerCapture = vi.fn();
    pointer(close, "pointerdown", 110, 130);
    pointer(close, "pointermove", 140, 160);
    pointer(close, "pointerup", 140, 160);
    close.click();
    expect(pill.setPointerCapture).not.toHaveBeenCalled();
    expect(savedUi()).toBeUndefined();
    expect(node(".player").classList.contains("minimized")).toBe(true);
    expect(node<HTMLElement>('[role="menu"]').hidden).toBe(false);
  });

  it.each([false, true])("閉じるアニメーションがreduced-motion=%sに従う", async reduced => {
    reducedMotion = reduced;
    await mount();
    update();
    animateElement.mockClear();
    node<HTMLButtonElement>('.header button[aria-label="閉じる"]').click();
    menuChoice("このタブで閉じる").click();
    receive({ type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true });
    const playerAnimations = animateElement.mock.calls.filter((_, index) => animateElement.mock.contexts[index] === node(".player"));
    expect(playerAnimations.length).toBeGreaterThan(0);
    const frames = playerAnimations.at(-1)![0] as Keyframe[];
    expect(frames.at(-1)?.opacity).toBe(0);
    if (reduced) expect(frames.every(frame => frame.transform === undefined)).toBe(true);
    else expect(frames.at(-1)?.transform).toContain("scale(");
  });

  it("閉じたShadow DOMにページ曲をプレビューし、追加といいねを送信する", async () => {
    await mount();
    update();
    expect(document.querySelector("[data-tc-jukebox-player]")?.shadowRoot).toBeNull();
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
    header.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 90, clientY: 110 }));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "overlay-ui", overlayUi: { x: 90, y: 110, minimized: false } });
    update({}, null);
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
    expect(node('[role="status"]').textContent).toBe("ダミーの追加エラー");
    expect(node<HTMLElement>('[role="status"]').hidden).toBe(true);
    expect([host.style.left, host.style.top, host.style.transform]).toEqual(draggedStyle);
    expect(animateElement).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();

    pointer(pill, "pointermove", innerWidth + 120, innerHeight + 120);
    flushFrame();
    expect(host.style.left).toBe(reduced ? `${innerWidth + 110}px` : "100px");
    expect(host.style.transform).toBe(reduced ? "" : `translate3d(${innerWidth + 10}px, ${innerHeight - 10}px, 0)`);
    pointer(pill, "pointerup", innerWidth + 120, innerHeight + 120);
    expect(node<HTMLElement>('[role="status"]').hidden).toBe(false);
    expect(savedUi()).toEqual({ x: innerWidth - 318 - 12, y: innerHeight - 52 - 12, minimized: true });
    expect(host.style.transform).toBe("");
    expect(animateElement.mock.contexts.filter(target => target === host)).toHaveLength(1);
    expect(animateElement.mock.contexts.filter(target => target === player)).toHaveLength(1);
    expect(postMessage.mock.calls.filter(([message]) => message.type === "overlay-ui")).toHaveLength(1);
  });

  it("ドラッグ閾値未満で受信した追加結果もポインターを離した後に表示を補正する", async () => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const pill = node<HTMLElement>(".pill");
    pointer(pill, "pointerdown", 110, 130);
    animateElement.mockClear();
    receive({ type: "overlay-result", ok: true });
    expect(animateElement).not.toHaveBeenCalled();
    pointer(pill, "pointerup", 110, 130);
    expect(animateElement.mock.contexts.filter(target => target === node(".player"))).toHaveLength(1);
    expect(savedUi()).toBeUndefined();
    pill.click();
    expect(node(".player").classList.contains("minimized")).toBe(false);
  });

  it("退出中のページ行のクローンをTab順から外し、元の行の操作を保つ", async () => {
    await mount();
    update({ current, playing: true });
    const buttons = [...node(".page-row").querySelectorAll("button")];
    expect(buttons.every(button => button.tabIndex === 0)).toBe(true);
    update({ current, playing: true }, null);
    const outgoing = node<HTMLElement>(".row-old");
    expect(outgoing.getAttribute("aria-hidden")).toBe("true");
    expect(outgoing.hasAttribute("inert")).toBe(true);
    const clonedButtons = [...outgoing.querySelectorAll("button")];
    expect(clonedButtons).toHaveLength(2);
    expect(clonedButtons.every(button => button.tabIndex === -1)).toBe(true);
    expect(buttons.every(button => button.tabIndex === 0)).toBe(true);
    update({ current, playing: true });
    node<HTMLButtonElement>(".page-row:not(.row-old) button").click();
    expect(postMessage).toHaveBeenLastCalledWith({ type: "add-page" });
  });

  it.each([
    ["ArrowLeft", 84, 120], ["ArrowRight", 116, 120],
    ["ArrowUp", 100, 104], ["ArrowDown", 100, 136],
  ])("最小化表示で%sを押すと16px移動して保存する", async (key, x, y) => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    node(".pill").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(savedUi()).toEqual({ x, y, minimized: true });
  });

  it.each(["Enter", " "])("最小化表示で%sを押すと展開する", async key => {
    await mount();
    update({}, page, { overlayUi: { x: 100, y: 120, minimized: true } });
    node(".pill").dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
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
    node(".pill").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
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
    expect(node<HTMLElement>(".pill").getAttribute("role")).toBe("button");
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
});
