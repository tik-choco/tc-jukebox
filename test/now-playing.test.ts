// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LyricsState } from "../src/shared/lyrics-types";
import type { PlayerView } from "../src/shared/messages";
import { NowPlaying } from "../src/dashboard/now-playing";
import { PlayerBar } from "../src/dashboard/player-bar";

const track = { id: "yt:dummy", title: "Dummy signal", artist: "Demo artist", tags: ["chill"] };
const next = { ...track, id: "yt:dummy2", title: "Dummy next" };
const state: PlayerView = { current: { track, liked: false, likedBy: 0 }, playing: true, position: 4, duration: 90,
  volume: 0.5, muted: false, queueIndex: 0, queueLength: 2, queueRevision: "revision", nearbyPeers: 0,
  onlinePeers: 0, network: "offline", needsGesture: false, overlayEnabled: true };
const container = document.createElement("div");
let lyrics: object;
let lyricsState: LyricsState;
const message = vi.fn(async (request: { type: string }) => {
  if (request.type === "popup-state") return { ok: true, state, settings: { playbackTarget: "panel" } };
  if (request.type === "queue-state") return { ok: true, queue: [track, next], queueIndex: 0, revision: "revision" };
  if (request.type === "lyrics-get") return lyrics;
  if (request.type === "lyrics-state") return lyricsState;
  return { ok: true };
});
const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() });
beforeEach(() => {
  lyrics = { status: "not-found" };
  lyricsState = { enabled: true };
  message.mockClear();
  vi.stubGlobal("chrome", { runtime: { sendMessage: message }, storage: { onChanged: event() }, permissions: { onRemoved: event() } });
});
afterEach(() => { act(() => render(null, container)); vi.unstubAllGlobals(); });

async function mount(value: PlayerView | undefined = state) {
  await act(async () => {
    render(createElement(NowPlaying, { state: value, library: [], recommendations: [], send: vi.fn() }), container);
  });
}

it("shows the empty state before playback", async () => {
  await mount({ ...state, current: undefined });
  expect(container.textContent).toContain("曲を再生すると");
  expect(container.querySelector("input")).toBeNull();
});

it("renders the current song, available controls, queue and unavailable lyrics", async () => {
  await mount();
  expect(container.querySelector("h2")?.textContent).toBe(track.title);
  expect(container.textContent).toContain("0:04");
  expect(container.textContent).toContain("1:30");
  expect(container.textContent).toContain("歌詞が見つかりません");
  expect(container.textContent).toContain(next.title);
  for (const label of ["前へ", "一時停止", "次へ", "シャッフル", "リピート オフ", "スリープタイマー", "再生位置"]) {
    expect(container.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
  }
  await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${next.title} を再生"]`)!.click());
  expect(message).toHaveBeenCalledWith({ target: "background", type: "queue-select", index: 1, revision: "revision" });
});

it("asks for renewed consent before requesting lyrics from Now Playing", async () => {
  lyricsState = { enabled: false, needsReconfirmation: true };
  await mount();
  expect(container.textContent).toContain("もう一度同意してください");
  expect(container.querySelector<HTMLButtonElement>(".lyrics-enable")).toMatchObject({
    hidden: false, textContent: "送信内容を確認する",
  });
  expect(message.mock.calls.some(([request]) => request.type === "lyrics-get")).toBe(false);
});

it("renders plain lyrics as text and seeks synchronized lines", async () => {
  lyrics = { status: "ready", lyrics: { plainLyrics: "Dummy <script> phrase\nSecond dummy phrase" } };
  await mount();
  expect(container.textContent).toContain("Dummy <script> phrase");
  expect(container.querySelector("script")).toBeNull();
  act(() => render(null, container));
  lyrics = { status: "ready", lyrics: { syncedLyrics: "[00:01.00]Dummy first\n[00:07.00]Dummy second" } };
  await mount();
  await act(async () => container.querySelectorAll<HTMLButtonElement>(".lyric-line")[1].click());
  expect(message).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "seek", value: 7 });
});

it("uses preview timing and disables queue and seeking during GLOBAL previews", async () => {
  await mount({ ...state, preview: { title: "Dummy preview", position: 2, duration: 8, playing: true, loading: false } });
  expect(container.textContent).toContain("0:02");
  expect(container.textContent).toContain("0:08");
  expect(container.querySelector<HTMLInputElement>('[aria-label="再生位置"]')?.disabled).toBe(true);
  expect(container.querySelector<HTMLButtonElement>('[aria-label="次へ"]')?.disabled).toBe(true);
});

it("opens Now Playing from both artwork and title and forwards playback state", async () => {
  const open = vi.fn();
  const received = vi.fn();
  await act(async () => render(createElement(PlayerBar, { onSettings: vi.fn(), onNowPlaying: open, onState: received }), container));
  await act(async () => { await Promise.resolve(); });
  const entries = container.querySelectorAll<HTMLButtonElement>(".player-bar-open");
  expect(entries).toHaveLength(2);
  act(() => { entries[0].click(); entries[1].click(); });
  expect(open).toHaveBeenCalledTimes(2);
  expect(received).toHaveBeenCalledWith(state);
});

it("keeps playback state available while hiding the fixed player bar", async () => {
  const received = vi.fn();
  const props = { onSettings: vi.fn(), onState: received, hidden: true };
  await act(async () => render(createElement(PlayerBar, props), container));
  await act(async () => { await Promise.resolve(); });
  expect(container.querySelector(".dashboard-player-bar")).toBeNull();
  expect(received).toHaveBeenCalledWith(state);
  act(() => render(createElement(PlayerBar, { ...props, hidden: false }), container));
  expect(container.querySelector(".dashboard-player-bar")).not.toBeNull();
});

it("labels unresolved external tracks using their source without assuming YouTube", async () => {
  await mount({ ...state, current: { ...state.current!, track: { ...track, id: "ext:dummy" } } });
  expect(container.querySelector(".now-playing-details .description")?.textContent).toBe("外部の音楽");
});
