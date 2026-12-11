// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { YoutubeCommand } from "../src/shared/messages";

let command: (message: YoutubeCommand) => void;
let disconnect: () => void;
let observeVideo: MutationCallback;
let videoObserver: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
let observePlayerClass: MutationCallback;
let playerObserver: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
let observerCount = 0;
let onNavigate: EventListener;
let video: HTMLVideoElement;
const audio = (volume: number, muted: boolean) => command({ type: "yt-cmd", cmd: "audio", volume, muted });

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  observerCount = 0;
  vi.stubGlobal("location", new URL("https://www.youtube.com/watch?v=dummyVid001"));
  vi.stubGlobal("MutationObserver", class {
    observe = vi.fn();
    disconnect = vi.fn();
    constructor(callback: MutationCallback) {
      // The content script creates the video observer first, then the player class observer.
      if (observerCount++ === 0) { observeVideo = callback; videoObserver = this; }
      else { observePlayerClass = callback; playerObserver = this; }
    }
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

function moviePlayer(...classes: string[]) {
  const player = document.body.appendChild(document.createElement("div"));
  player.id = "movie_player";
  player.classList.add(...classes);
  return player;
}

it("restores TC audio as soon as the player leaves the ad state, without waiting for the periodic check", () => {
  const player = moviePlayer();
  audio(30, true);
  expect(playerObserver.observe).toHaveBeenCalledWith(player, { attributes: true, attributeFilter: ["class"] });
  player.classList.add("ad-showing");
  video.volume = 0.8;
  video.muted = false;
  video.dispatchEvent(new Event("volumechange"));
  observePlayerClass([], {} as MutationObserver);
  expect(video.volume).toBe(0.8);
  expect(video.muted).toBe(false);

  // YouTube restores its own audio while the ad class is still present, then removes the class.
  player.classList.remove("ad-showing");
  observePlayerClass([], {} as MutationObserver);
  expect(video.volume).toBe(0.3);
  expect(video.muted).toBe(true);

  command({ type: "yt-observe", active: false });
  expect(playerObserver.disconnect).toHaveBeenCalled();
});

it("does not touch audio during an ad on play, playing, metadata or video replacement", () => {
  const player = moviePlayer("ad-showing");
  vi.spyOn(video, "play").mockResolvedValue(undefined);
  audio(30, true);
  command({ type: "yt-cmd", cmd: "play" });
  for (const type of ["play", "playing", "loadedmetadata", "volumechange"]) video.dispatchEvent(new Event(type));
  expect(video.volume).toBe(1);
  expect(video.muted).toBe(false);

  const next = document.createElement("video");
  vi.spyOn(next, "play").mockResolvedValue(undefined);
  video.replaceWith(next);
  vi.advanceTimersByTime(1_000);
  expect(next.volume).toBe(1);
  expect(next.muted).toBe(false);

  player.classList.remove("ad-showing");
  observePlayerClass([], {} as MutationObserver);
  expect(next.volume).toBe(0.3);
  expect(next.muted).toBe(true);
});

it("applies TC audio to the watch player's main video rather than an earlier video element", () => {
  const player = moviePlayer();
  const main = player.appendChild(document.createElement("video"));
  main.className = "html5-main-video";
  audio(30, true);
  expect(main.volume).toBe(0.3);
  expect(main.muted).toBe(true);
  expect(video.volume).toBe(1);
  expect(video.muted).toBe(false);
});


it("judges ads by the watch player even when a hover preview player comes first", () => {
  const preview = document.body.appendChild(document.createElement("div"));
  preview.className = "html5-video-player";
  const player = moviePlayer("ad-showing");
  const main = player.appendChild(document.createElement("video"));
  main.className = "html5-main-video";
  const setVolume = vi.fn();
  const setMuted = vi.fn();
  Object.defineProperties(main, {
    volume: { configurable: true, get: () => 0.8, set: setVolume },
    muted: { configurable: true, get: () => false, set: setMuted },
  });
  vi.spyOn(main, "play").mockResolvedValue(undefined);
  audio(30, true);
  expect(playerObserver.observe).toHaveBeenCalledWith(player, { attributes: true, attributeFilter: ["class"] });
  command({ type: "yt-cmd", cmd: "play" });
  for (const type of ["play", "playing", "loadedmetadata", "volumechange"]) main.dispatchEvent(new Event(type));
  observePlayerClass([], {} as MutationObserver);
  vi.advanceTimersByTime(3_000);
  expect(setVolume).not.toHaveBeenCalled();
  expect(setMuted).not.toHaveBeenCalled();

  player.classList.remove("ad-showing");
  observePlayerClass([], {} as MutationObserver);
  expect(setVolume).toHaveBeenCalledWith(0.3);
  expect(setMuted).toHaveBeenCalledWith(true);
});
