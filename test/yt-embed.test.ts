import { describe, expect, it } from "vitest";
import { EMBED_ORIGIN, embedCommand, embedListening, embedUrl, parseEmbedMessage } from "../src/shared/yt-embed";

describe("YouTube embed protocol", () => {
  it("builds an identified nocookie iframe URL", () => {
    const url = new URL(embedUrl("dummyVid001", `chrome-extension://${"a".repeat(32)}`));
    expect(url.origin).toBe(EMBED_ORIGIN);
    expect(url.pathname).toBe("/embed/dummyVid001");
    expect(url.searchParams.get("enablejsapi")).toBe("1");
    expect(url.searchParams.get("playsinline")).toBe("1");
    expect(url.searchParams.get("origin")).toBe(`chrome-extension://${"a".repeat(32)}`);
    expect(() => embedUrl("../invalid", "https://example.com")).toThrow();
  });
  it("encodes commands and listening handshake", () => {
    expect(JSON.parse(embedCommand("loadVideoById", [{ videoId: "dummyVid001", startSeconds: 10 }]))).toEqual({
      event: "command", func: "loadVideoById", args: [{ videoId: "dummyVid001", startSeconds: 10 }], id: "tc-jukebox",
    });
    expect(JSON.parse(embedCommand("playVideo"))).toMatchObject({ func: "playVideo", args: [] });
    expect(JSON.parse(embedCommand("pauseVideo"))).toMatchObject({ func: "pauseVideo", args: [] });
    expect(JSON.parse(embedCommand("seekTo", [25, true]))).toMatchObject({ func: "seekTo", args: [25, true] });
    expect(JSON.parse(embedListening())).toEqual({ event: "listening", id: "tc-jukebox", channel: "widget" });
    expect(() => embedCommand("untrustedFunction")).toThrow();
  });
  it("parses infoDelivery and initialDelivery, including partial updates", () => {
    for (const event of ["infoDelivery", "initialDelivery"]) {
      expect(parseEmbedMessage(JSON.stringify({ event, info: { currentTime: 4, duration: 200, playerState: 1, videoData: { video_id: "dummyVid001" } } }), EMBED_ORIGIN))
        .toEqual({ type: "info", info: { currentTime: 4, duration: 200, playerState: 1, videoId: "dummyVid001" } });
    }
    expect(parseEmbedMessage({ event: "infoDelivery", info: { currentTime: 5 } }, EMBED_ORIGIN)).toEqual({ type: "info", info: { currentTime: 5 } });
  });
  it("parses ready, state changes, autoplay blocks and embedding errors", () => {
    expect(parseEmbedMessage({ event: "onReady" }, EMBED_ORIGIN)).toEqual({ type: "ready" });
    for (const state of [-1, 0, 1, 2, 3, 5]) expect(parseEmbedMessage({ event: "onStateChange", info: state }, EMBED_ORIGIN)).toEqual({ type: "stateChange", state });
    for (const code of [101, 150, 152, 153]) expect(parseEmbedMessage({ event: "onError", info: code }, EMBED_ORIGIN)).toEqual({ type: "error", code });
    expect(parseEmbedMessage({ event: "onAutoplayBlocked" }, EMBED_ORIGIN)).toEqual({ type: "blocked" });
  });
  it.each(["https://www.youtube-nocookie.com.evil.example", "http://www.youtube-nocookie.com", "https://www.youtube.com", "null"])("ignores other origin %s", origin => {
    expect(parseEmbedMessage({ event: "onError", info: 153 }, origin)).toBeUndefined();
  });
  it.each([null, [], "invalid JSON", {}, { event: "onError", info: "153" }, { event: "onStateChange", info: 9 },
    { event: "infoDelivery", info: { currentTime: -1, duration: Infinity, playerState: "1", videoData: { video_id: "invalid" } } },
    { event: "infoDelivery", info: null }, { event: "unknown" }])("ignores malformed messages %#", value => {
    expect(parseEmbedMessage(value, EMBED_ORIGIN)).toBeUndefined();
  });
});
