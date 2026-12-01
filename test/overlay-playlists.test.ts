// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayOutbound, OverlayState, PlayerView } from "../src/shared/messages";

let root: ShadowRoot;
let receive: (message: OverlayOutbound) => void;
let listeners: [EventTarget, string, EventListenerOrEventListenerObject][];
const sendMessage = vi.fn();
const animation = vi.fn();
const track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: [] };
const state: PlayerView = {
  current: { track, liked: false, likedBy: 0 }, playing: true, volume: 80, muted: false,
  position: 0, duration: 0, queueIndex: 0, queueLength: 1, nearbyPeers: 0,
  onlinePeers: 0, network: "offline", needsGesture: false, overlayEnabled: true,
};
const page: NonNullable<OverlayState["page"]> = {
  trackId: "sp:dummyPage", site: "Spotify", title: "ページ曲", artist: "歌手", playing: true, inLibrary: false, liked: false,
};
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
const update = (player: PlayerView, pageTrack?: typeof page) => receive({ type: "state", state: player, page: pageTrack, siteHidden: false });
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  listeners = [];
  sendMessage.mockReset().mockResolvedValue({ ok: true, playlists: [{ id: "dummy-list", name: "選ぶ", containsTrack: false }] });
  animation.mockReset().mockImplementation(() => ({ cancel: vi.fn() }));
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ matches: true, media: query, addEventListener: vi.fn() } as unknown as MediaQueryList));
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animation });
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, options) { root = attach.call(this, options); return root; });
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation((type, listener, options) => { listeners.push([target, type, listener]); add(type, listener, options); });
  }
  vi.stubGlobal("chrome", {
    runtime: { id: "dummy-extension", sendMessage, getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() }, connect: () => ({
      postMessage: vi.fn(), onMessage: { addListener: (listener: typeof receive) => { receive = listener; } }, onDisconnect: { addListener: vi.fn() },
    }) },
    storage: { local: { get: vi.fn(async () => ({})) }, onChanged: { addListener: vi.fn() } },
  });
  await import("../src/content/overlay");
});
afterEach(() => {
  for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
  document.querySelector("[data-tc-jukebox-player]")?.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "animate");
  vi.unstubAllGlobals();
});

it("adds the playing snapshot to a playlist in the managed YouTube tab", async () => {
  receive({ type: "state", state, isPlayerTab: true, siteHidden: false });
  root.querySelector<HTMLButtonElement>(".playlist-add")!.click();
  await flush();
  expect(document.querySelector(".playlist-picker")).toBeNull();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-list", track });
  root.querySelector<HTMLInputElement>('.playlist-picker input[type="checkbox"]')!.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add", id: "dummy-list", tracks: [track] });
  expect(root.querySelector('.completion-snackbar[aria-live="polite"]')?.textContent).toBe("✓ 選ぶ に追加しました");
  const frames = animation.mock.calls.map(([frames]) => frames).flat() as Keyframe[];
  expect(frames.every(frame => frame.transform === undefined)).toBe(true);
});

it("adds provider page songs while previewing and while another song plays", async () => {
  update({ ...state, playing: false }, page);
  root.querySelector<HTMLButtonElement>(".playlist-add")!.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-list", page: true, trackId: page.trackId });
  root.querySelector<HTMLElement>('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  update(state, page);
  const pageAdd = root.querySelector<HTMLButtonElement>(".page-playlist-add")!;
  expect(pageAdd.hidden).toBe(false);
  pageAdd.click();
  await flush();
  root.querySelector<HTMLInputElement>('.playlist-picker input[type="checkbox"]')!.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add-page", id: "dummy-list", trackId: page.trackId });
  expect(root.querySelector('.playlist-picker [role="status"]')?.textContent).toBe("✓ 選ぶ に追加しました");
  expect(root.querySelector('.completion-snackbar[role="status"]')?.textContent).toBe("✓ 選ぶ に追加しました");
});

it("times out and re-enables a playlist checkbox when the add response is missing", async () => {
  update(state, page);
  root.querySelector<HTMLButtonElement>(".page-playlist-add")!.click();
  await flush();
  sendMessage.mockReturnValueOnce(new Promise(() => undefined));
  const checkbox = root.querySelector<HTMLInputElement>('.playlist-picker input[type="checkbox"]')!;
  checkbox.click();
  expect(checkbox.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(10000);
  expect(root.querySelector('.playlist-picker [role="status"]')?.textContent).toBe("追加できませんでした");
  expect(checkbox.checked).toBe(false);
  expect(checkbox.disabled).toBe(false);
  checkbox.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(root.querySelector('.playlist-picker [role="status"]')?.textContent).toBe("✓ 選ぶ に追加しました");
});

it("offers the Spotify track URL before the page reports media playback", async () => {
  const id = "DummySpotifyTrackId001";
  vi.stubGlobal("location", new URL(`https://open.spotify.com/track/${id}`));
  update({ ...state, current: undefined, playing: false });
  const add = root.querySelector<HTMLButtonElement>(".url-playlist-add")!;
  expect(add.hidden).toBe(false);
  add.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-list", page: true, trackId: `sp:${id}` });
});
