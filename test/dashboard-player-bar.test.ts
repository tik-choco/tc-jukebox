// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { PlayerBar } from "../src/dashboard/player-bar";
import type { PopupStateResult } from "../src/shared/messages";

let container: HTMLDivElement;
let data: Extract<PopupStateResult, { ok: true }>;
let notify: () => void;
let disconnect: () => void;
const sendMessage = vi.fn();
const settings = vi.fn();
const portDisconnect = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  data = {
    ok: true, tabHidden: false, playlists: [],
    state: { playing: true, volume: 80, muted: false, position: 0, duration: 100, queueIndex: 0, queueLength: 2,
      nearbyPeers: 0, onlinePeers: 0, network: "offline", needsGesture: false, overlayEnabled: true, output: "tab",
      current: { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "ローカルのテスト曲", artist: "テスト歌手", tags: [] }, liked: false, likedBy: 0 } },
    settings: { overlayEnabled: true, overlayHiddenSites: [], playbackTarget: "tab", autoImport: false, shareByDefault: false, aiTaggingEnabled: false, aiConfigured: false },
  };
  sendMessage.mockReset().mockImplementation(async message => {
    if (message.type === "popup-state") return structuredClone(data);
    if (message.type === "player-command" && message.cmd === "toggle") {
      if (data.state.preview) data.state.preview.playing = !data.state.preview.playing;
      else data.state.playing = !data.state.playing;
    }
    if (message.type === "start-playback") data.state.playing = true;
    if (message.type === "player-command" && message.cmd === "volume") data.state.volume = message.value;
    return { ok: true };
  });
  settings.mockReset();
  portDisconnect.mockReset();
  vi.stubGlobal("chrome", {
    runtime: { sendMessage, connect: vi.fn(() => ({
      onMessage: { addListener: (listener: typeof notify) => { notify = listener; } },
      onDisconnect: { addListener: (listener: typeof disconnect) => { disconnect = listener; } },
      disconnect: portDisconnect,
    })) },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});
afterEach(() => {
  render(null, container);
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount() {
  await act(async () => { render(createElement(PlayerBar, { onSettings: settings }), container); });
  await act(async () => { await Promise.resolve(); });
}
async function update() { await act(async () => { notify(); }); }
async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(node => node.getAttribute("aria-label") === label || node.textContent === label)!;
  await act(async () => { button.click(); });
  await act(async () => { await Promise.resolve(); });
}

it("hides without a track, then follows the existing background state notifications", async () => {
  const current = data.state.current;
  data.state.current = undefined;
  await mount();
  expect(container.querySelector('[role="region"]')).toBeNull();
  data.state.current = current;
  await update();
  expect(container.querySelector('[role="region"][aria-label="再生中"]')).not.toBeNull();
  expect(container.textContent).toContain("ローカルのテスト曲");
  expect(container.textContent).toContain("YouTube タブ");
  expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: "popup" });
});

it("uses the existing transport messages and reflects playing as a pressed primary button", async () => {
  await mount();
  expect(container.querySelector('.playback-button--primary')?.getAttribute("aria-pressed")).toBe("true");
  await click("一時停止");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "toggle" });
  expect(container.querySelector('.playback-button--primary')?.getAttribute("aria-pressed")).toBe("false");
  await click("再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "start-playback", playbackTarget: "tab" });
  for (const [label, cmd] of [["前へ", "prev"], ["次へ", "next"]]) {
    await click(label);
    expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd });
  }
  for (const button of container.querySelectorAll(".player-bar-transport button")) expect(button.getAttribute("aria-label")).toBeTruthy();
});

it("shows the background's YouTube preparation state and prevents repeat transport actions", async () => {
  data.state.playing = false;
  data.state.preparing = true;
  await mount();
  expect(container.querySelector('[role="status"]')?.textContent).toBe("YouTube を準備しています…");
  const controls = [...container.querySelectorAll<HTMLButtonElement>(".player-bar-transport button")];
  expect(controls.every(button => button.disabled)).toBe(true);
  sendMessage.mockClear();
  await click("再生");
  expect(sendMessage).not.toHaveBeenCalled();
  data.state.preparing = false;
  data.state.playing = true;
  await update();
  expect(container.textContent).not.toContain("YouTube を準備しています…");
  expect(controls.every(button => !button.disabled)).toBe(true);
});

it("reuses volume keyboard and mute controls", async () => {
  await mount();
  const slider = container.querySelector<HTMLInputElement>('[aria-label="音量"]')!;
  await act(async () => { slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "volume", value: 75 });
  await click("ミュート");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "mute" });
});

it("marks preview visibly, omits unrelated artwork, and uses preview toggle without starting a queue", async () => {
  data.state.preview = { title: "試聴のテスト曲", playing: false, position: 0, duration: 90, loading: false };
  data.state.current!.track.artwork = "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg";
  await mount();
  expect(container.querySelector(".player-bar-title")?.textContent).toBe("試聴 · 試聴のテスト曲");
  expect(container.textContent).toContain("近くの人の AI 曲 (試聴)");
  expect(container.querySelector("img")).toBeNull();
  expect([...container.querySelectorAll<HTMLButtonElement>(".player-bar-skip")].every(button => button.disabled)).toBe(true);
  await click("再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "toggle" });
  expect(sendMessage.mock.calls.some(([message]) => message.type === "start-playback")).toBe(false);
  data.state.preview.loading = true;
  await update();
  expect(container.querySelector<HTMLButtonElement>(".playback-button--primary")!.disabled).toBe(true);
  expect(container.querySelector('[role="status"]')?.textContent).toContain("音声を取得");
});

it("offers existing destination actions and validates artwork URLs", async () => {
  data.state.current!.track.artwork = "https://untrusted.example.test/art.png";
  await mount();
  expect(container.querySelector("img")).toBeNull();
  await click("再生の設定を開く");
  expect(settings).toHaveBeenCalledOnce();
  data.state.playerTabOpen = true;
  await update();
  await click("プレーヤーのタブを開く");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "open-player-tab" });
});

it("reconnects the state watcher after a worker disconnect", async () => {
  await mount();
  vi.useFakeTimers();
  await act(async () => { disconnect(); await vi.advanceTimersByTimeAsync(1000); });
  expect(chrome.runtime.connect).toHaveBeenCalledTimes(2);
});

it("wires playback modes, sleep timer and dashboard keyboard to background", async () => {
  await mount();
  await click("リピート オフ");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "repeat" });
  await click("シャッフル");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "shuffle" });
  const timer = container.querySelector<HTMLSelectElement>('[aria-label="スリープタイマー"]')!;
  await act(async () => { timer.value = "30"; timer.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "sleep-timer", value: 30 });
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "seek", value: 5 });
  data.state.repeat = "one"; data.state.shuffled = true;
  await update();
  expect(container.querySelector('[aria-label="リピート 1 曲"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[aria-label="シャッフル"]')?.getAttribute("aria-pressed")).toBe("true");
});

it("measures wrapped bar height and clears the layout reservation when playback disappears", async () => {
  container.className = "app-shell";
  let resize = () => {};
  let height = 96;
  const stop = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect = stop;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height }) as DOMRect);
  await mount();
  expect(container.style.getPropertyValue("--player-bar-height")).toBe("96px");
  height = 156;
  resize();
  expect(container.style.getPropertyValue("--player-bar-height")).toBe("156px");
  data.state.current = undefined;
  await update();
  await act(async () => { await Promise.resolve(); });
  expect(container.style.getPropertyValue("--player-bar-height")).toBe("");
  expect(stop).toHaveBeenCalledOnce();
});


it.each([
  ["ja", "この曲を再生するには YouTube 動画のリンクを貼り付けてください。", "YouTube リンクを貼り付ける", "YouTube 動画のリンク", "再生をやり直す", "有効な YouTube 動画のリンクを入力してください。"],
  ["en-US", "Paste a YouTube video link to play this song.", "Paste a YouTube link", "YouTube video link", "Retry playback", "Enter a valid YouTube video link."],
  ["zh-CN", "粘贴 YouTube 视频链接即可播放这首歌。", "粘贴 YouTube 链接", "YouTube 视频链接", "重试播放", "请输入有效的 YouTube 视频链接。"],
])("opens a focused recovery field and handles retry in %s", async (language, status, action, label, retry, invalid) => {
  Object.assign(chrome, { i18n: { getUILanguage: () => language } });
  const track = data.state.current!.track;
  track.id = "sp:fixture";
  delete track.youtubeId;
  data.state.playing = false;
  data.state.videoLookupFailed = true;
  sendMessage.mockImplementation(async message => {
    if (message.type === "popup-state") return structuredClone(data);
    if (message.url === "bad input") return { ok: false, error: invalid };
    track.youtubeId = "dummyVid003";
    data.state.videoLookupFailed = false;
    return { ok: true };
  });

  await mount();
  expect(container.querySelector('[role="status"]')?.textContent).toBe(status);
  await click(action);
  const field = container.querySelector<HTMLInputElement>('input[type="url"]')!;
  expect(field.labels?.[0].textContent).toBe(label);
  expect(document.activeElement).toBe(field);
  const submit = async (value: string) => {
    field.value = value;
    await act(async () => { field.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  };
  expect(field.form!.querySelector('[type="submit"]')?.textContent).toBe(retry);
  await submit("bad input");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(invalid);
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe("bad input");

  const url = "https://youtu.be/dummyVid003";
  await submit(url);
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playback-retry-link", trackId: "sp:fixture", url });
  expect(field.isConnected).toBe(false);
});
