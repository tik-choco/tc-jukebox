import { describe, expect, it } from "vitest";
import { parseSpotifyUrl } from "../src/shared/spotify-url";

const id = "DummySpotifyTrackId002";

describe("Spotify public URL", () => {
  it.each(["track", "album", "playlist"] as const)("accepts %s and locale-prefixed paths", (type) => {
    expect(parseSpotifyUrl(`https://open.spotify.com/${type}/${id}?si=example`)).toEqual({ type, id });
    expect(parseSpotifyUrl(`https://open.spotify.com/intl-ja/${type}/${id}`)).toEqual({ type, id });
  });

  it.each([
    `https://open.spotify.com.evil.example/track/${id}`,
    `http://open.spotify.com/track/${id}`,
    `https://dummy@open.spotify.com/track/${id}`,
    `https://open.spotify.com:444/track/${id}`,
    `https://open.spotify.com/artist/${id}`,
    `https://open.spotify.com/track/${id}/extra`,
    "https://open.spotify.com/track/short",
    "invalid",
  ])("rejects %s", (url) => expect(parseSpotifyUrl(url)).toBeUndefined());
});
