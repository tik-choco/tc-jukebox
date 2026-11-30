// @vitest-environment happy-dom
import { stubIframeWindows } from "./iframe-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanelEmbed } from "../src/panel/embed";
import { EMBED_ORIGIN } from "../src/shared/yt-embed";

describe("panel iframe lifecycle", () => {
  let container: HTMLElement;
  let panel: ReturnType<typeof createPanelEmbed>;
  const report = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(() => {});

    stubIframeWindows();
    vi.stubGlobal("location", { origin: `chrome-extension://${"a".repeat(32)}` });
    container = document.createElement("div");
    document.body.append(container);
    report.mockClear();
    panel = createPanelEmbed(container, report);
  });
  afterEach(() => {
    panel.dispose();
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  function receive(data: unknown, origin = EMBED_ORIGIN, source: MessageEventSource | null = container.querySelector("iframe")!.contentWindow) {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
  }
  function load(generation: number, videoId: string, position: number, playing = true) {
    panel.load(generation, videoId, position, playing);
    vi.spyOn(container.querySelector("iframe")!.contentWindow!, "postMessage").mockImplementation(() => {});
  }
  it("reuses its iframe when moving to the next video and ignores old video info", () => {
    load(1, "dummyVid001", 0);
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    receive({ event: "onReady" });
    load(2, "dummyVid002", 15);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(post).toHaveBeenCalledWith(expect.stringContaining('"func":"loadVideoById"'), EMBED_ORIGIN);
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" }, playerState: 0 } });
    expect(report).not.toHaveBeenCalled();
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid002" }, playerState: 1, currentTime: 15, duration: 120 } });
    expect(report).toHaveBeenLastCalledWith(2, { type: "state", videoId: "dummyVid002", currentTime: 15, duration: 120, paused: false, ended: false });
  });
  it("starts a freshly mounted frame at the saved position before API readiness", () => {
    load(1, "dummyVid001", 37.75);
    const setter = vi.mocked(Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src")!.set!);
    const url = new URL(setter.mock.calls.at(-1)![0]);
    expect(url.searchParams.get("start")).toBe("37");
    const post = vi.spyOn(container.querySelector("iframe")!.contentWindow!, "postMessage");
    receive({ event: "onReady" });
    expect(post).toHaveBeenCalledWith(expect.stringContaining('"args":[37.75,true]'), EMBED_ORIGIN);
  });
  it("preserves iframe identity for switches before readiness", () => {
    load(1, "dummyVid001", 0);
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    load(2, "dummyVid002", 25, false);
    receive({ event: "onReady" });
    expect(container.querySelector("iframe")).toBe(frame);
    expect(post).toHaveBeenCalledWith(expect.stringContaining('"func":"cueVideoById"'), EMBED_ORIGIN);
    expect(post).toHaveBeenCalledWith(expect.stringContaining('"func":"pauseVideo"'), EMBED_ORIGIN);
  });
  it("ignores messages from another window or origin", () => {
    load(1, "dummyVid001", 0);
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" } } });
    receive({ event: "onError", info: 153 }, EMBED_ORIGIN, window);
    receive({ event: "onError", info: 153 }, "https://example.com");
    expect(report).not.toHaveBeenCalled();
    receive({ event: "onError", info: 153 });
    expect(report).toHaveBeenCalledWith(1, { type: "error", code: 153 });
  });
  it.each(["onError", "onAutoplayBlocked"])("does not attribute delayed %s to the next video", event => {
    load(1, "dummyVid001", 0);
    receive({ event: "onReady" });
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" } } });
    load(2, "dummyVid002", 0);
    receive({ event, info: 150 });
    receive({ event: "onStateChange", info: 0 });
    expect(report).not.toHaveBeenCalled();
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid002" }, playerState: 1 } });
    expect(report.mock.calls).toEqual([[2, expect.objectContaining({ type: "state", videoId: "dummyVid002", paused: false })]]);
    vi.advanceTimersByTime(12_000);
    expect(report).toHaveBeenCalledTimes(1);
  });
  it("discards a delayed error when switching before the first video identity arrives", () => {
    load(1, "dummyVid001", 0);
    load(2, "dummyVid002", 0);
    receive({ event: "onError", info: 150 });
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid002" } } });
    expect(report).not.toHaveBeenCalled();
    receive({ event: "onError", info: 150 });
    expect(report).toHaveBeenCalledWith(2, { type: "error", code: 150 });
  });
  it("holds initial errors until the iframe confirms the current video", () => {
    load(1, "dummyVid001", 0);
    receive({ event: "onError", info: 150 });
    expect(report).not.toHaveBeenCalled();
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" } } });
    expect(report).toHaveBeenCalledWith(1, { type: "error", code: 150 });
  });
  it("discards a previous generation's error when reloading the same video", () => {
    load(1, "dummyVid001", 0);
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" } } });
    load(2, "dummyVid001", 0);
    receive({ event: "onError", info: 150 });
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" } } });
    expect(report).not.toHaveBeenCalled();
    receive({ event: "onError", info: 150 });
    expect(report).toHaveBeenCalledWith(2, { type: "error", code: 150 });
  });
  it("suppresses pending and newly received autoplay blocks after pausing", () => {
    load(1, "dummyVid001", 0);
    receive({ event: "onAutoplayBlocked" });
    panel.command("pause");
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" } } });
    receive({ event: "onAutoplayBlocked" });
    vi.advanceTimersByTime(12_000);
    expect(report).not.toHaveBeenCalled();
    panel.command("play");
    receive({ event: "onAutoplayBlocked" });
    expect(report).toHaveBeenCalledWith(1, { type: "blocked" });
  });
  it("revokes event confirmation when the iframe reports an old video", () => {
    load(1, "dummyVid001", 0);
    load(2, "dummyVid002", 0);
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid002" } } });
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid001" } } });
    receive({ event: "onError", info: 150 });
    receive({ event: "onAutoplayBlocked" });
    receive({ event: "onStateChange", info: 0 });
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid002" } } });
    expect(report).not.toHaveBeenCalled();
    receive({ event: "onAutoplayBlocked" });
    expect(report).toHaveBeenCalledWith(2, { type: "blocked" });
  });
  it("destroys its browsing context on stop and cancels timers", () => {
    load(1, "dummyVid001", 0);
    panel.stop();
    expect(container.querySelector("iframe")).toBeNull();
    vi.advanceTimersByTime(15_000);
    expect(report).not.toHaveBeenCalled();
  });
  it("reports unavailable embeds and blocked autoplay separately", () => {
    load(1, "dummyVid001", 0);
    vi.advanceTimersByTime(12_000);
    expect(report).toHaveBeenLastCalledWith(1, { type: "error", code: 5 });
    load(2, "dummyVid002", 0);
    receive({ event: "onReady" });
    receive({ event: "infoDelivery", info: { videoData: { video_id: "dummyVid002" } } });
    vi.advanceTimersByTime(12_000);
    expect(report).toHaveBeenLastCalledWith(2, { type: "blocked" });
  });
  it("falls back on timeout when a switched video never confirms its identity", () => {
    load(1, "dummyVid001", 0);
    receive({ event: "onReady" });
    load(2, "dummyVid002", 0);
    receive({ event: "onError", info: 150 });
    expect(report).not.toHaveBeenCalled();
    vi.advanceTimersByTime(12_000);
    expect(report).toHaveBeenLastCalledWith(2, { type: "error", code: 5 });
  });
});
