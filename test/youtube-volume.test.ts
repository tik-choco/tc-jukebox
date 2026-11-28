// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { YoutubeCommand } from "../src/shared/messages";

let command: (message: YoutubeCommand) => void;
let video: HTMLVideoElement;
const audio = (volume: number, muted: boolean) => command({ type: "yt-cmd", cmd: "audio", volume, muted });

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("https://www.youtube.com/watch?v=dummyVid001"));
  vi.stubGlobal("MutationObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("chrome", { runtime: { connect: () => ({
    onMessage: { addListener: (listener: typeof command) => { command = listener; } },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
  }) } });
  video = document.body.appendChild(document.createElement("video"));
  await import("../src/content/youtube");
});

afterEach(() => {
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
