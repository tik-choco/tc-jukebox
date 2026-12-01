import { describe, expect, it } from "vitest";
import { isYoutubeAd, shouldReportEnded } from "../src/content/playback";

describe("YouTubeの曲終了判定", () => {
  const finished = { ad: false, urlVideoId: "abcdefghijk", playingVideoId: "abcdefghijk", duration: 100, currentTime: 100 };
  it("両方の広告クラスを検出する", () => {
    expect(isYoutubeAd(["html5-video-player", "ad-showing"])).toBe(true);
    expect(isYoutubeAd(["ad-interrupting"])).toBe(true);
    expect(isYoutubeAd(["html5-video-player"])).toBe(false);
  });
  it("広告の終了と別の動画への遷移を曲の終了にしない", () => {
    expect(shouldReportEnded({ ...finished, ad: true })).toBe(false);
    expect(shouldReportEnded({ ...finished, urlVideoId: "lmnopqrstuv" })).toBe(false);
    expect(shouldReportEnded({ ...finished, playingVideoId: "" })).toBe(false);
  });
  it("allows a native media end when autoplay already changed the URL, not a mid-track navigation", () => {
    const advanced = { ...finished, urlVideoId: "lmnopqrstuv", mediaEnded: true };
    expect(shouldReportEnded(advanced)).toBe(true);
    expect(shouldReportEnded({ ...advanced, mediaEnded: false })).toBe(false);
    expect(shouldReportEnded({ ...advanced, currentTime: 25 })).toBe(false);
    expect(shouldReportEnded({ ...advanced, ad: true })).toBe(false);
  });
  it("長さが既知で終了1.5秒前以降の曲だけ終了にする", () => {
    expect(shouldReportEnded({ ...finished, currentTime: 98.5 })).toBe(true);
    expect(shouldReportEnded({ ...finished, currentTime: 98.49 })).toBe(false);
    expect(shouldReportEnded({ ...finished, duration: 0 })).toBe(false);
    expect(shouldReportEnded({ ...finished, duration: Infinity })).toBe(false);
    expect(shouldReportEnded({ ...finished, currentTime: NaN })).toBe(false);
  });
});
