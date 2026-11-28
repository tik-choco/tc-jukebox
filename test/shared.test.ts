import { afterEach, describe, expect, it, vi } from "vitest";
import { pkceChallenge } from "../src/shared/spotify";
import { fetchYouTubeTrack, parseYouTubeUrl, youtubeThumbnail } from "../src/shared/youtube";
import { normalizeOverlaySite, overlaySiteFromUrl } from "../src/shared/storage";

const id = "dummyVid001";

afterEach(() => vi.unstubAllGlobals());

describe("YouTube URL", () => {
  it.each([
    `https://www.youtube.com/watch?v=${id}&t=42`,
    `https://youtu.be/${id}?si=example`,
    `https://www.youtube.com/shorts/${id}`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`,
  ])("extracts the video ID from %s", (url) => {
    expect(parseYouTubeUrl(url)).toBe(id);
  });

  it.each([
    `https://www.youtube.com.evil.example/watch?v=${id}`,
    `https://youtu.be/${id}/extra`,
    `https://www.youtube.com/playlist?v=${id}`,
    "https://www.youtube.com/watch?v=short",
    `javascript:https://www.youtube.com/watch?v=${id}`,
    "invalid",
  ])("rejects %s", (url) => {
    expect(parseYouTubeUrl(url)).toBeUndefined();
  });

  it("uses the official thumbnail CDN", () => {
    expect(youtubeThumbnail(id)).toBe(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`);
  });

  it("parses raw oEmbed titles before returning song metadata", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ title: "Artist - Song - Part Two [MV]", author_name: "Channel" }))));
    expect(await fetchYouTubeTrack(id)).toMatchObject({ title: "Song - Part Two", artist: "Artist", youtubeId: id });
  });
});

it("computes the RFC 7636 S256 challenge", async () => {
  expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
    .toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

it("computes S256 for the additional supplied verifier", async () => {
  expect(await pkceChallenge("dBjftJeZ4CVP-mJ0kK4he8iqm4NYPw2NX6xV0VyD2CM"))
    .toBe("0n3XuM7JLplnRTXuaoF0Cr7Vil4bGdkhQp0z5IxSgOY");
});

it("normalizes overlay hostnames across case, ports, trailing dots, and IDN", () => {
  expect(overlaySiteFromUrl("HTTPS://EXAMPLE.TEST.:8443/path")).toBe("example.test");
  expect(normalizeOverlaySite("EXAMPLE.TEST.")).toBe("example.test");
  expect(normalizeOverlaySite("münich.example.test.")).toBe("xn--mnich-kva.example.test");
  expect(overlaySiteFromUrl("https://münich.example.test./")).toBe("xn--mnich-kva.example.test");
});
