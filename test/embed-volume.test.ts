// @vitest-environment happy-dom
import { stubIframeWindows } from "./iframe-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanelEmbed } from "../src/panel/embed";
import { EMBED_ORIGIN, embedCommand, parseEmbedMessage } from "../src/shared/yt-embed";

describe("embedded audio settings", () => {
  let container: HTMLElement;
  let player: ReturnType<typeof createPanelEmbed>;
  const report = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(() => {});

    stubIframeWindows();
    vi.stubGlobal("location", { origin: `chrome-extension://${"a".repeat(32)}` });
    container = document.createElement("div");
    document.body.append(container);
    report.mockClear();
    player = createPanelEmbed(container, report);
  });
  afterEach(() => {
    player.dispose();
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  function receive(event: string, info?: unknown) {
    window.dispatchEvent(new MessageEvent("message", {
      origin: EMBED_ORIGIN, source: container.querySelector("iframe")!.contentWindow,
      data: { event, info },
    }));
  }
  function start(volume = 35, muted = true) {
    player.load(1, "dummyVid001", 0, true, volume, muted);
    const post = vi.spyOn(container.querySelector("iframe")!.contentWindow!, "postMessage").mockImplementation(() => {});
    receive("onReady");
    receive("infoDelivery", { videoData: { video_id: "dummyVid001" } });
    return post;
  }
  it("applies volume and mute on readiness and after changing videos", () => {
    const post = start();
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [35]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
    post.mockClear();
    player.load(2, "dummyVid002", 0, true, 65, false);
    expect(post).toHaveBeenCalledWith(expect.stringContaining('"func":"loadVideoById"'), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [65]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("unMute"), EMBED_ORIGIN);
    post.mockClear();
    receive("infoDelivery", { videoData: { video_id: "dummyVid002" } });
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [65]), EMBED_ORIGIN);
  });
  it("preserves audio settings when moving to a fresh iframe", () => {
    start(25, true);
    player.stop();
    player.load(2, "dummyVid002", 17, false, 25, true);
    const post = vi.spyOn(container.querySelector("iframe")!.contentWindow!, "postMessage").mockImplementation(() => {});
    receive("onReady");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [25]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
  });
  it("keeps extension audio authoritative before readiness", () => {
    player.load(1, "dummyVid001", 0, true, 80, false);
    const post = vi.spyOn(container.querySelector("iframe")!.contentWindow!, "postMessage").mockImplementation(() => {});
    receive("initialDelivery", { videoData: { video_id: "dummyVid001" }, volume: 5, muted: true });
    expect(report).not.toHaveBeenCalled();
    player.command("volume", 70);
    player.command("mute", 1);
    receive("onReady");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [70]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
  });
  it("restores TC audio after delayed stale telemetry without reporting a setting change", () => {
    const post = start(80, false);
    player.command("volume", 35);
    player.command("mute", 1);
    receive("infoDelivery", { volume: 35, muted: true });
    vi.advanceTimersByTime(6_000);
    post.mockClear();
    receive("infoDelivery", { volume: 80, muted: false });
    expect(report).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [35]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
    post.mockClear();
    receive("infoDelivery", { volume: 35, muted: true });
    expect(post).not.toHaveBeenCalled();
    player.command("play");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [35]), EMBED_ORIGIN);
  });
  it.each(["infoDelivery", "initialDelivery"])("restores TC settings when %s carries YouTube saved audio after loading", event => {
    const post = start(35, true);
    player.load(2, "dummyVid002", 0, true, 35, true);
    post.mockClear();
    receive(event, { videoData: { video_id: "dummyVid002" }, volume: 100, muted: false });
    expect(report).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [35]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
    vi.advanceTimersByTime(1_000);
    post.mockClear();
    receive(event, { volume: 100, muted: false });
    expect(report).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [35]), EMBED_ORIGIN);
  });
  it.each([80, 80.25])("ignores matching and rounded volume echoes (%s) without a feedback loop", echo => {
    const post = start(80.25, false);
    post.mockClear();
    receive("infoDelivery", { volume: echo, muted: false });
    receive("infoDelivery", { volume: echo });
    receive("infoDelivery", { muted: false });
    expect(report).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
  it("restores the saved volume even when it differs by only one point", () => {
    const post = start(80, false);
    post.mockClear();
    receive("infoDelivery", { volume: 81, muted: false });
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [80]), EMBED_ORIGIN);
  });
  it.each([-1, 101, NaN, Infinity])("rejects invalid audio values %s", value => {
    const post = start();
    post.mockClear();
    player.command("volume", value);
    expect(post).not.toHaveBeenCalled();
    expect(parseEmbedMessage({ event: "infoDelivery", info: { volume: value } }, EMBED_ORIGIN)).toBeUndefined();
  });
});
