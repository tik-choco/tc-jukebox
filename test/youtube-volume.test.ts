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

it("never opens a visualizer source connection for YouTube playback", () => {
  expect(chrome.runtime.connect).toHaveBeenCalledTimes(1);
  expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: "yt" });
  const captureStream = vi.fn();
  Object.defineProperty(video, "captureStream", { configurable: true, value: captureStream });
  vi.spyOn(video, "play").mockResolvedValue(undefined);
  command({ type: "yt-observe", active: true });
  audio(50, false);
  command({ type: "yt-cmd", cmd: "play" });
  video.dispatchEvent(new Event("playing"));
  vi.advanceTimersByTime(5_000);
  expect(chrome.runtime.connect).not.toHaveBeenCalledWith({ name: "visualizer-source" });
  expect(captureStream).not.toHaveBeenCalled();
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

  disconnect();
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
  expect(chrome.runtime.connect).toHaveBeenCalledTimes(2);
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
  const reconnectedPort = vi.mocked(chrome.runtime.connect).mock.results.at(-1)!.value;
  expect(reconnectedPort.postMessage).not.toHaveBeenCalled();
  rejectPlay(new DOMException("Playback blocked", "NotAllowedError"));
  await Promise.resolve();
  expect(reconnectedPort.postMessage).not.toHaveBeenCalled();
});

it.each([
  { hidden: false, elapsed: 0 },
  { hidden: false, elapsed: 6_000 },
  { hidden: true, elapsed: 6_000 },
])("restores managed audio on volumechange with hidden=$hidden after $elapsed ms", ({ hidden, elapsed }) => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  vi.spyOn(video, "paused", "get").mockReturnValue(false);
  audio(40, true);
  video.dispatchEvent(new Event("playing"));
  vi.advanceTimersByTime(elapsed);
  video.volume = 0.7;
  video.muted = false;
  video.dispatchEvent(new Event("volumechange"));
  expect(video.volume).toBe(0.4);
  expect(video.muted).toBe(true);
});

it("restores managed audio after an ad ends without correcting audio during the ad", () => {
  const player = document.body.appendChild(document.createElement("div"));
  player.id = "movie_player";
  audio(30, true);
  player.classList.add("ad-showing");
  video.volume = 0.8;
  video.muted = false;
  video.dispatchEvent(new Event("volumechange"));
  vi.advanceTimersByTime(1_000);
  expect(video.volume).toBe(0.8);
  expect(video.muted).toBe(false);

  player.classList.remove("ad-showing");
  vi.advanceTimersByTime(1_000);
  expect(video.volume).toBe(0.3);
  expect(video.muted).toBe(true);
});

it("does not rewrite matching audio or loop on synchronous volumechange events", () => {
  let volume = 1;
  let muted = false;
  const setVolume = vi.fn((value: number) => {
    volume = value;
    video.dispatchEvent(new Event("volumechange"));
  });
  const setMuted = vi.fn((value: boolean) => {
    muted = value;
    video.dispatchEvent(new Event("volumechange"));
  });
  Object.defineProperties(video, {
    volume: { configurable: true, get: () => volume, set: setVolume },
    muted: { configurable: true, get: () => muted, set: setMuted },
  });
  audio(25, true);
  expect(setVolume).toHaveBeenCalledTimes(1);
  expect(setMuted).toHaveBeenCalledTimes(1);

  volume = 0.9;
  muted = false;
  video.dispatchEvent(new Event("volumechange"));
  expect(volume).toBe(0.25);
  expect(muted).toBe(true);
  expect(setVolume).toHaveBeenCalledTimes(2);
  expect(setMuted).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(10_000);
  expect(setVolume).toHaveBeenCalledTimes(2);
  expect(setMuted).toHaveBeenCalledTimes(2);
});

it("stops correcting volumechange events when the tab is no longer managed", () => {
  audio(20, true);
  command({ type: "yt-observe", active: false });
  video.volume = 0.8;
  video.muted = false;
  video.dispatchEvent(new Event("volumechange"));
  vi.advanceTimersByTime(1_000);
  expect(video.volume).toBe(0.8);
  expect(video.muted).toBe(false);
});
