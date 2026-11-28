import { describe, expect, it, vi } from "vitest";
import { importSpotifyUrl, parseSpotifyEmbed, parseSpotifyUrl } from "../src/shared/spotify-embed";

const id = "DummySpotifyTrackId002";
const secondId = "DummySpotifyTrackId003";
const fixture = (entity: unknown) => `<html><script type="application/json" id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { state: { data: { entity } } } } })}</script></html>`;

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

describe("Spotify embed parser", () => {
  it("reads a track entity and sanitizes its artwork", () => {
    const tracks = parseSpotifyEmbed(fixture({
      type: "track", uri: `spotify:track:${id}`, name: "曲名", artists: [{ name: "歌手" }, { name: "ゲスト" }], duration: 213573,
      visualIdentity: { image: [{ url: "https://i.scdn.co/image/example" }] },
    }));
    expect(tracks).toEqual([{
      id: `sp:${id}`, spotifyId: id, youtubeId: undefined, title: "曲名", artist: "歌手, ゲスト",
      durationSec: 214, artwork: "https://i.scdn.co/image/example", tags: [],
    }]);
  });

  it.each(["playlist", "album"])("reads %s trackList using subtitles and ignores non-track entries", (type) => {
    expect(parseSpotifyEmbed(fixture({ type, trackList: [
      { uri: `spotify:track:${id}`, title: "First", subtitle: "Artist", duration: 180000 },
      { uri: "spotify:episode:DummySpotifyTrackId002", title: "Podcast", subtitle: "Host" },
      { uri: `spotify:track:${secondId}`, title: "Second", artists: [{ name: "Other" }], duration_ms: 200000 },
    ] })).map((track) => [track.spotifyId, track.artist, track.durationSec])).toEqual([
      [id, "Artist", 180], [secondId, "Other", 200],
    ]);
  });

  it("deduplicates tracks and caps imports at 100", () => {
    const entries = Array.from({ length: 105 }, (_, index) => ({
      uri: `spotify:track:${String(index).padStart(22, "0")}`, title: `Track ${index}`, subtitle: "Artist",
    }));
    expect(parseSpotifyEmbed(fixture({ type: "playlist", trackList: [entries[0], ...entries] }))).toHaveLength(100);
  });

  it("drops artwork outside the allowed HTTPS hosts and bounds external strings", () => {
    const [track] = parseSpotifyEmbed(fixture({ type: "track", uri: `spotify:track:${id}`, title: "x".repeat(250),
      subtitle: "y".repeat(150), visualIdentity: { image: [{ url: "https://evil.example/image" }] }, duration: "bad" }));
    expect(track.title).toHaveLength(200);
    expect(track.artist).toHaveLength(120);
    expect(track.artwork).toBeUndefined();
    expect(track.durationSec).toBeUndefined();
  });

  it.each(["<html></html>", '<script id="__NEXT_DATA__">invalid</script>', fixture({ type: "track", name: "missing URI" }), fixture({ trackList: [] })])(
    "explains missing or changed structures in Japanese", (html) => {
      expect(() => parseSpotifyEmbed(html)).toThrow("Spotify の公開ページから曲情報を読み取れませんでした");
    });

  it("fetches the fixed embed endpoint without authentication", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture({
      type: "track", uri: `spotify:track:${id}`, title: "Title", subtitle: "Artist",
    })));
    expect(await importSpotifyUrl(`https://open.spotify.com/intl-ja/track/${id}`, fetchImpl)).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledWith(`https://open.spotify.com/embed/track/${id}`, { signal: expect.any(AbortSignal) });
  });

  it("reports HTTP and network failures", async () => {
    const url = `https://open.spotify.com/track/${id}`;
    await expect(importSpotifyUrl(url, vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 404 })))).rejects.toThrow("404");
    await expect(importSpotifyUrl(url, vi.fn<typeof fetch>().mockRejectedValue(new Error("network")))).rejects.toThrow("接続できませんでした");
  });
});
