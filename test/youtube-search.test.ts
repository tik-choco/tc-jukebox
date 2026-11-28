import { describe, expect, it, vi } from "vitest";
import { resolveYouTubeId } from "../src/shared/youtube-search";

const html = (data: unknown) => `<script>var ytInitialData = ${JSON.stringify(data)};</script>`;
const searchResults = (contents: unknown[]) => ({
  contents: {
    twoColumnSearchResultsRenderer: {
      primaryContents: { sectionListRenderer: { contents } },
    },
  },
});

describe("YouTube resolution failures", () => {
  it.each([429, 503])("rejects HTTP %i so the caller can retry", async (status) => {
    const fetchImpl = vi.fn(async () => new Response("unavailable", { status }));
    await expect(resolveYouTubeId("Artist", "Song", fetchImpl)).rejects.toThrow(`HTTP ${status}`);
  });

  it.each([new TypeError("Network failure"), new DOMException("Timed out", "TimeoutError")])(
    "propagates transport failures",
    async (error) => {
      const fetchImpl = vi.fn(async () => { throw error; });
      await expect(resolveYouTubeId("Artist", "Song", fetchImpl)).rejects.toBe(error);
    },
  );

  it.each([
    "<html>Consent required</html>",
    "<script>var ytInitialData = {broken};</script>",
    '<script>var ytInitialData = {"contents":',
    html({ unexpected: "changed response" }),
    html({ contents: { twoColumnSearchResultsRenderer: { primaryContents: {} } } }),
    html(searchResults([{ itemSectionRenderer: { contents: [{ videoRenderer: { videoId: "invalid" } }] } }])),
  ])("rejects missing, malformed or unrecognized search responses", async (body) => {
    const fetchImpl = vi.fn(async () => new Response(body));
    await expect(resolveYouTubeId("Artist", "Song", fetchImpl)).rejects.toThrow("could not be parsed");
  });

  it("returns undefined for a recognized search with no results", async () => {
    const body = html(searchResults([
      { itemSectionRenderer: { contents: [{ messageRenderer: { text: { simpleText: "No results found" } } }] } },
    ]));
    await expect(resolveYouTubeId("Artist", "Song", vi.fn(async () => new Response(body)))).resolves.toBeUndefined();
  });

  it("returns undefined when a recognized search has only excluded videos", async () => {
    const body = html(searchResults([
      { adSlotRenderer: { videoRenderer: { videoId: "aaaaaaaaaaa" } } },
      { videoRenderer: { videoId: "bbbbbbbbbbb", badges: [{ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_LIVE_NOW" } }] } },
    ]));
    await expect(resolveYouTubeId("Artist", "Song", vi.fn(async () => new Response(body)))).resolves.toBeUndefined();
  });

  it("resolves the first eligible search video", async () => {
    const body = html(searchResults([
      { videoRenderer: { videoId: "dummyVid001" } },
    ]));
    await expect(resolveYouTubeId("Artist", "Song", vi.fn(async () => new Response(body)))).resolves.toBe("dummyVid001");
  });
});
