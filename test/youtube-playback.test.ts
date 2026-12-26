import { describe, expect, it } from "vitest";
import { isYoutubeAd } from "../src/content/playback";

describe("YouTubeの広告判定", () => {
  it("両方の広告クラスを検出する", () => {
    expect(isYoutubeAd(["html5-video-player", "ad-showing"])).toBe(true);
    expect(isYoutubeAd(["ad-interrupting"])).toBe(true);
    expect(isYoutubeAd(["html5-video-player"])).toBe(false);
  });
});
