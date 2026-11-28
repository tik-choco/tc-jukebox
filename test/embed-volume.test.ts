// @vitest-environment happy-dom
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
  it("imports user changes once and ignores command echoes and unconfirmed identities", () => {
    const post = start(80, false);
    receive("infoDelivery", { volume: 80, muted: false });
    expect(report).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    post.mockClear();
    receive("infoDelivery", { volume: 25, muted: true });
    expect(report).toHaveBeenCalledExactlyOnceWith(1, { type: "volume", volume: 25, muted: true });
    expect(post).not.toHaveBeenCalled();
    receive("infoDelivery", { volume: 25, muted: true });
    expect(report).toHaveBeenCalledTimes(1);
    player.command("pause");
    vi.advanceTimersByTime(100);
    player.command("play");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [25]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
    player.command("volume", 55);
    player.command("mute", 0);
    receive("infoDelivery", { volume: 55, muted: false });
    expect(report).toHaveBeenCalledTimes(1);
    player.load(2, "dummyVid002", 0);
    receive("infoDelivery", { videoData: { video_id: "dummyVid001" }, volume: 5, muted: true });
    expect(report).toHaveBeenCalledTimes(1);
  });
  it.each([-1, 0, 1])("ignores matching echoes with a volume difference of %s", difference => {
    const post = start(80, false);
    receive("infoDelivery", { volume: 80 + difference, muted: false });
    receive("infoDelivery", { volume: 80 + difference });
    receive("infoDelivery", { muted: false });
    expect(report).not.toHaveBeenCalled();
    post.mockClear();
    player.command("play");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [80]), EMBED_ORIGIN);
  });
  it("imports partial volume and mute changes immediately after an extension command", () => {
    const post = start(80, false);
    player.command("volume", 60);
    receive("infoDelivery", { volume: 25 });
    receive("infoDelivery", { muted: true });
    expect(report.mock.calls).toEqual([
      [1, { type: "volume", volume: 25, muted: false }],
      [1, { type: "volume", volume: 25, muted: true }],
    ]);
    post.mockClear();
    player.command("play");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [25]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
  });
  it("keeps the requested volume when a rounding echo accompanies a user mute change", () => {
    const post = start(80, false);
    receive("infoDelivery", { volume: 79, muted: true });
    expect(report).toHaveBeenCalledExactlyOnceWith(1, { type: "volume", volume: 80, muted: true });
    post.mockClear();
    player.command("play");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [80]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("mute"), EMBED_ORIGIN);
  });
  it("accepts a return to the last sent settings after the echo window", () => {
    const post = start(80, false);
    vi.advanceTimersByTime(100);
    receive("infoDelivery", { volume: 25, muted: true });
    vi.advanceTimersByTime(400);
    receive("infoDelivery", { volume: 80, muted: false });
    expect(report.mock.calls).toEqual([
      [1, { type: "volume", volume: 25, muted: true }],
      [1, { type: "volume", volume: 80, muted: false }],
    ]);
    post.mockClear();
    player.command("play");
    expect(post).toHaveBeenCalledWith(embedCommand("setVolume", [80]), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(embedCommand("unMute"), EMBED_ORIGIN);
  });
  it.each([-1, 101, NaN, Infinity])("rejects invalid audio values %s", value => {
    const post = start();
    post.mockClear();
    player.command("volume", value);
    expect(post).not.toHaveBeenCalled();
    expect(parseEmbedMessage({ event: "infoDelivery", info: { volume: value } }, EMBED_ORIGIN)).toBeUndefined();
  });
});
