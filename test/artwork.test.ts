import { describe, expect, it } from "vitest";
import { sanitizeArtwork } from "../src/core/protocol";

describe("音楽サイトのアートワーク", () => {
  it.each([
    "i1.sndcdn.com", "lh3.googleusercontent.com",
  ])("許可した HTTPS CDN %s を受理する", host => {
    const url = `https://${host}/artwork.jpg`;
    expect(sanitizeArtwork(url)).toBe(url);
  });

  it.each([1, 2, 3, 4, 5])("omits legacy iTunes Search artwork from CDN %i", (cdn) => {
    expect(sanitizeArtwork(`https://is${cdn}-ssl.mzstatic.com/image/600x600bb.jpg`)).toBeUndefined();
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
