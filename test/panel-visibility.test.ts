// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardPanelVisibility } from "../src/panel/visibility";
import type { createPanelEmbed } from "../src/panel/embed";
import type { EmbedEvent } from "../src/shared/yt-embed";

describe("visible panel playback", () => {
  let video: HTMLElement;
  let notice: HTMLElement;
  let guard: ReturnType<typeof guardPanelVisibility>;
  let resize: () => void;
  let frameRect: DOMRect;
  let panelRect: DOMRect;
  const embed = { load: vi.fn(), command: vi.fn(), stop: vi.fn(), dispose: vi.fn() };
  const onLoadError = vi.fn();
  const playback = (paused: boolean): EmbedEvent => ({
    type: "state", videoId: "dummyVid001", currentTime: 12, duration: 100, paused, ended: false,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
    });
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(400);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(500);
    const panel = document.createElement("main");
    video = document.createElement("div");
    notice = document.createElement("p");
    notice.textContent = "サイドパネルを広げると再生できます";
    panel.append(video, notice);
    document.body.append(panel);
    frameRect = new DOMRect(12, 50, 376, 212);
    panelRect = new DOMRect(0, 0, 400, 500);
    vi.spyOn(video, "getBoundingClientRect").mockImplementation(() => frameRect);
    vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() => panelRect);
    guard = guardPanelVisibility(video, notice, embed as ReturnType<typeof createPanelEmbed>, onLoadError);
  });
  afterEach(() => {
    guard.stop();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("pauses when viewport clipping leaves less than 200px and resumes after widening", () => {
    guard.load(1, "dummyVid001", 12);
    guard.observe(playback(false));
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(249);
    window.dispatchEvent(new Event("resize"));
    expect(embed.command).toHaveBeenLastCalledWith("pause");
    expect(notice.hidden).toBe(false);
    expect(video.classList.contains("too-small")).toBe(true);
    guard.observe(playback(true));
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(500);
    resize();
    expect(embed.command).toHaveBeenLastCalledWith("play");
    expect(notice.hidden).toBe(true);
    expect(video.classList.contains("too-small")).toBe(false);
    expect(embed.load).toHaveBeenCalledTimes(1);
  });

  it("holds the newest load and seek while panel width is too narrow", () => {
    panelRect = new DOMRect(0, 0, 211, 500);
    resize();
    guard.load(1, "dummyVid001", 12);
    guard.load(2, "dummyVid002", 15);
    guard.command("seek", 30);
    expect(embed.load).not.toHaveBeenCalled();
    expect(notice.hidden).toBe(false);
    panelRect = new DOMRect(0, 0, 400, 500);
    resize();
    expect(embed.load).toHaveBeenCalledExactlyOnceWith(2, "dummyVid002", 30, true, 80, false);
  });

  it("retains changed audio while waiting for sufficient visible space", () => {
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    guard.load(1, "dummyVid001", 0, true, 30, false);
    guard.command("volume", 55);
    guard.command("mute", 1);
    expect(embed.command).not.toHaveBeenCalled();
    frameRect = new DOMRect(0, 0, 200, 200);
    resize();
    expect(embed.load).toHaveBeenCalledExactlyOnceWith(1, "dummyVid001", 0, true, 55, true);
  });

  it("accepts exactly 200 by 200 visible pixels", () => {
    frameRect = new DOMRect(0, 0, 200, 200);
    panelRect = new DOMRect(0, 0, 200, 200);
    resize();
    guard.load(1, "dummyVid001", 0);
    expect(embed.load).toHaveBeenCalledWith(1, "dummyVid001", 0, true, 80, false);
    expect(notice.hidden).toBe(true);
  });

  it("preserves a paused load and explicit pause across size recovery", () => {
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    guard.load(1, "dummyVid001", 0, false);
    frameRect = new DOMRect(0, 0, 200, 200);
    resize();
    expect(embed.load).toHaveBeenLastCalledWith(1, "dummyVid001", 0, false, 80, false);
    guard.command("play");
    guard.observe(playback(false));
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    guard.command("pause");
    embed.command.mockClear();
    frameRect = new DOMRect(0, 0, 200, 200);
    resize();
    expect(embed.command).not.toHaveBeenCalled();
  });

  it("preserves a pause from the iframe controls", () => {
    guard.load(1, "dummyVid001", 0);
    guard.observe(playback(false));
    guard.observe(playback(true));
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    embed.command.mockClear();
    frameRect = new DOMRect(0, 0, 200, 200);
    resize();
    expect(embed.command).not.toHaveBeenCalled();
  });

  it("enforces pause for incoming play commands and unexpected iframe playback while undersized", () => {
    guard.load(1, "dummyVid001", 0);
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    guard.command("play");
    guard.observe(playback(false));
    expect(embed.command).toHaveBeenLastCalledWith("pause");
    expect(embed.command.mock.calls.some(([cmd]) => cmd === "play")).toBe(false);
    frameRect = new DOMRect(0, 0, 200, 200);
    resize();
    expect(embed.command).toHaveBeenLastCalledWith("play");
  });

  it("does not resurrect a stopped pending load when size recovers", () => {
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    guard.load(1, "dummyVid001", 0);
    guard.stop();
    guard.command("play");
    frameRect = new DOMRect(0, 0, 200, 200);
    resize();
    expect(embed.load).not.toHaveBeenCalled();
    expect(embed.command).not.toHaveBeenCalled();
  });

  it.each([false, true])("does not revive the previous load before a replacement when loaded=%s", loaded => {
    if (loaded) guard.load(1, "dummyVid001", 0);
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    if (!loaded) guard.load(1, "dummyVid001", 0);
    embed.load.mockClear();
    embed.command.mockClear();
    frameRect = new DOMRect(0, 0, 200, 200);
    // The new request arrives before the ResizeObserver callback.
    guard.load(2, "dummyVid002", 15);
    expect(embed.load).toHaveBeenCalledExactlyOnceWith(2, "dummyVid002", 15, true, 80, false);
    expect(embed.command).not.toHaveBeenCalled();
  });

  it("reports a deferred load failure through the normal fallback callback", () => {
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    guard.load(2, "dummyVid002", 15);
    embed.load.mockImplementationOnce(() => { throw new Error("load failed"); });
    frameRect = new DOMRect(0, 0, 200, 200);
    expect(() => resize()).not.toThrow();
    expect(onLoadError).toHaveBeenCalledExactlyOnceWith(2);
    embed.command.mockClear();
    frameRect = new DOMRect(0, 0, 199, 200);
    resize();
    frameRect = new DOMRect(0, 0, 200, 200);
    resize();
    expect(embed.command).not.toHaveBeenCalled();
  });
});
