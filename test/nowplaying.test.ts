import { describe, expect, it } from "vitest";
import { extractSpotifyTrackId, ListeningTracker } from "../src/shared/listening";

describe("累計再生時間", () => {
  it("30秒以上の再生で一度だけ通知する", () => {
    const tracker = new ListeningTracker();
    expect(tracker.sample("song", true, 0)).toBe(false);
    expect(tracker.sample("song", true, 29_999)).toBe(false);
    expect(tracker.sample("song", true, 30_000)).toBe(true);
    expect(tracker.sample("song", true, 60_000)).toBe(false);
  });

  it("一時停止中の時間を除き、再生の累計を保持する", () => {
    const tracker = new ListeningTracker();
    tracker.sample("song", true, 0);
    tracker.sample("song", true, 15_000);
    tracker.sample("song", false, 16_000);
    tracker.sample("song", false, 100_000);
    expect(tracker.sample("song", true, 101_000)).toBe(false);
    expect(tracker.sample("song", true, 115_999)).toBe(false);
    expect(tracker.sample("song", true, 116_000)).toBe(true);
  });

  it("別の曲に変わったら累計をリセットする", () => {
    const tracker = new ListeningTracker();
    tracker.sample("first", true, 0);
    tracker.sample("first", true, 29_000);
    expect(tracker.sample("second", true, 30_000)).toBe(false);
    expect(tracker.sample("second", true, 59_999)).toBe(false);
    expect(tracker.sample("second", true, 60_000)).toBe(true);
  });

  it("曲が変わって戻ってきたときは改めて30秒を要求する", () => {
    const tracker = new ListeningTracker();
    tracker.sample("first", true, 0);
    expect(tracker.sample("first", true, 30_000)).toBe(true);
    tracker.sample("second", true, 31_000);
    tracker.sample("first", true, 32_000);
    expect(tracker.sample("first", true, 61_999)).toBe(false);
    expect(tracker.sample("first", true, 62_000)).toBe(true);
  });

  it("メタ情報が消えた場合と明示的リセット後に時間を持ち越さない", () => {
    const tracker = new ListeningTracker();
    tracker.sample("song", true, 0);
    tracker.sample("song", true, 20_000);
    tracker.sample("", false, 21_000);
    tracker.sample("song", true, 22_000);
    expect(tracker.sample("song", true, 32_000)).toBe(false);
    tracker.reset();
    expect(tracker.sample("song", true, 100_000)).toBe(false);
  });

  it("時計が戻っても再生時間を加算しない", () => {
    const tracker = new ListeningTracker();
    tracker.sample("song", true, 10_000);
    expect(tracker.sample("song", true, 0)).toBe(false);
    expect(tracker.sample("song", true, 29_999)).toBe(false);
  });
});

describe("Spotifyの再生中リンク", () => {
  const id = "DummySpotifyTrackId001";
  it("トラックURIを読む", () => {
    expect(extractSpotifyTrackId([`spotify:track:${id}`])).toBe(id);
  });
  it("相対リンクと国コード付きリンクを読む", () => {
    expect(extractSpotifyTrackId([`/track/${id}?si=example`])).toBe(id);
    expect(extractSpotifyTrackId([`https://open.spotify.com/intl-ja/track/${id}`])).toBe(id);
  });
  it("曲以外・不正ID・外部ホストのリンクを無視する", () => {
    expect(extractSpotifyTrackId([
      `https://open.spotify.com/album/${id}`,
      `https://evil.example/track/${id}`,
      `https://open.spotify.com.evil.example/track/${id}`,
      `/track/${id}suffix`,
      "spotify:track:short",
    ])).toBeUndefined();
  });
});
