import { describe, expect, it } from "vitest";
import { sanitizeArtwork } from "../src/core/protocol";

describe("音楽サイトのアートワーク", () => {
  it.each([
    "is1-ssl.mzstatic.com", "is2-ssl.mzstatic.com", "is3-ssl.mzstatic.com",
    "is4-ssl.mzstatic.com", "is5-ssl.mzstatic.com", "i1.sndcdn.com", "lh3.googleusercontent.com",
  ])("許可した HTTPS CDN %s を受理する", host => {
    const url = `https://${host}/artwork.jpg`;
    expect(sanitizeArtwork(url)).toBe(url);
  });

  it.each([
    "http://is1-ssl.mzstatic.com/artwork.jpg",
    "https://is6-ssl.mzstatic.com/artwork.jpg",
    "https://is1-ssl.mzstatic.com.evil.example/artwork.jpg",
    "https://i1.sndcdn.com.evil.example/artwork.jpg",
    "https://lh3.googleusercontent.com.evil.example/artwork.jpg",
    "https://music.apple.com/artwork.jpg",
    "https://m.media-amazon.com/artwork.jpg",
  ])("許可外画像 %s を破棄する", url => {
    expect(sanitizeArtwork(url)).toBeUndefined();
  });
});
