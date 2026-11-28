// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { YoutubeCommand } from "../src/shared/messages";

let command: (message: YoutubeCommand) => void;
let disconnect: () => void;
let observeVideo: MutationCallback;
let videoObserver: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
let onNavigate: EventListener;
let video: HTMLVideoElement;
const audio = (volume: number, muted: boolean) => command({ type: "yt-cmd", cmd: "audio", volume, muted });

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("https://www.youtube.com/watch?v=dummyVid001"));
  vi.stubGlobal("MutationObserver", class {
    observe = vi.fn();
    disconnect = vi.fn();
    constructor(callback: MutationCallback) { observeVideo = callback; videoObserver = this; }
  });
  vi.stubGlobal("chrome", { runtime: { connect: vi.fn(({ name }: { name: string }) => ({
    onMessage: { addListener: (listener: typeof command) => { if (name === "yt") command = listener; } },
    onDisconnect: { addListener: (listener: () => void) => { if (name === "yt") disconnect = listener; } },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  })) } });
  video = document.body.appendChild(document.createElement("video"));
  const addListener = vi.spyOn(document, "addEventListener");
  await import("../src/content/youtube");
  onNavigate = addListener.mock.calls.find(([type]) => type === "yt-navigate-finish")![1] as EventListener;
  addListener.mockRestore();
});

afterEach(() => {
  document.removeEventListener("yt-navigate-finish", onNavigate);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("applies the owned tab settings and restores them at playback and metadata events", () => {
  expect(video.volume).toBe(1);
  audio(30, true);
  const play = vi.spyOn(video, "play").mockResolvedValue(undefined).mockImplementationOnce(async () => {
    expect(video.volume).toBe(0.3);
    expect(video.muted).toBe(true);
  });
  video.volume = 0.9;
  video.muted = false;
  command({ type: "yt-cmd", cmd: "play" });
  expect(play).toHaveBeenCalledOnce();
  video.volume = 0.9;
  video.muted = false;
  video.dispatchEvent(new Event("play"));
  expect(video.volume).toBe(0.3);
  expect(video.muted).toBe(true);
  audio(60, false);
  video.volume = 0.1;
  video.muted = true;
  video.dispatchEvent(new Event("loadedmetadata"));
  expect(video.volume).toBe(0.6);
  expect(video.muted).toBe(false);
});

it("starts visualizer source connections only after the managed-tab handshake", () => {
  expect(chrome.runtime.connect).toHaveBeenCalledTimes(1);
  expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: "yt" });
  command({ type: "yt-observe", active: true });
  expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: "visualizer-source" });
  command({ type: "yt-observe", active: false });
});

it("reapplies audio when YouTube replaces the video element and ignores invalid values", () => {
  audio(0, true);
  audio(NaN, false);
  const next = document.createElement("video");
  video.replaceWith(next);
  vi.advanceTimersByTime(1_000);
  expect(next.volume).toBe(0);
  expect(next.muted).toBe(true);
  audio(100, false);
  expect(next.volume).toBe(1);
  expect(next.muted).toBe(false);
});

it("suspends saved audio and play intent after disconnect until the background manages the tab again", () => {
  expect(videoObserver.observe).not.toHaveBeenCalled();
  audio(20, true);
  expect(videoObserver.observe).toHaveBeenCalledOnce();
  const oldPlay = vi.spyOn(video, "play").mockResolvedValue(undefined);
  command({ type: "yt-cmd", cmd: "play" });
  expect(oldPlay).toHaveBeenCalledOnce();
  oldPlay.mockClear();
  const sourceDisconnect = vi.mocked(chrome.runtime.connect).mock.results[1].value.disconnect;

  disconnect();
  expect(sourceDisconnect).toHaveBeenCalledOnce();
  expect(videoObserver.disconnect).toHaveBeenCalledOnce();
  video.volume = 0.8;
  video.muted = false;
  video.dispatchEvent(new Event("play"));
  video.dispatchEvent(new Event("loadedmetadata"));
  expect(oldPlay).not.toHaveBeenCalled();
  expect(video.volume).toBe(0.8);
  expect(video.muted).toBe(false);

  const next = document.createElement("video");
  const nextPlay = vi.spyOn(next, "play").mockResolvedValue(undefined);
  video.replaceWith(next);
  observeVideo([], {} as MutationObserver);
  document.dispatchEvent(new Event("yt-navigate-finish"));
  vi.advanceTimersByTime(2_000);
  next.dispatchEvent(new Event("loadedmetadata"));
  expect(next.volume).toBe(1);
  expect(next.muted).toBe(false);
  expect(nextPlay).not.toHaveBeenCalled();
  expect(chrome.runtime.connect).toHaveBeenCalledTimes(3);
  expect(videoObserver.observe).toHaveBeenCalledOnce();

  command({ type: "yt-observe", active: true });
  expect(videoObserver.observe).toHaveBeenCalledTimes(2);
  expect(next.volume).toBe(0.2);
  expect(next.muted).toBe(true);
  expect(nextPlay).toHaveBeenCalledOnce();
});

it("ignores a pending play rejection after disconnect and an unauthorised reconnect", async () => {
  let rejectPlay!: (reason: unknown) => void;
  vi.spyOn(video, "play").mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectPlay = reject; }));
  command({ type: "yt-cmd", cmd: "play" });
  disconnect();
  vi.advanceTimersByTime(1_000);
  const reconnectedPort = vi.mocked(chrome.runtime.connect).mock.results[2].value;
  expect(reconnectedPort.postMessage).not.toHaveBeenCalled();
  rejectPlay(new DOMException("Playback blocked", "NotAllowedError"));
  await Promise.resolve();
  expect(reconnectedPort.postMessage).not.toHaveBeenCalled();
});

it("keeps saved audio during background startup and respects subsequent native changes", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  vi.spyOn(video, "paused", "get").mockReturnValue(false);
  audio(40, true);
  video.dispatchEvent(new Event("playing"));
  video.volume = 1;
  video.muted = false;
  video.currentTime = 0.5;
  vi.advanceTimersByTime(1_000);
  expect(video.volume).toBe(0.4);
  expect(video.muted).toBe(true);

  video.volume = 1;
  vi.advanceTimersByTime(1_000);
  expect(video.volume).toBe(0.4);

  hidden.mockReturnValue(false);
  video.volume = 0.7;
  vi.advanceTimersByTime(1_000);
  expect(video.volume).toBe(0.7);

  hidden.mockReturnValue(true);
  vi.advanceTimersByTime(5_000);
  video.volume = 0.8;
  video.muted = false;
  vi.advanceTimersByTime(1_000);
  expect(video.volume).toBe(0.8);
  expect(video.muted).toBe(false);
});
