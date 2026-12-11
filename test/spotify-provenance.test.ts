import { describe, expect, it } from "vitest";
import { friendShare } from "../src/background/friends";
import type { LibraryEntry } from "../src/core/types";
import { hasRestrictedSpotifyMetadata } from "../src/shared/spotify-metadata";
import { parseLibrary } from "../src/shared/vault-data-validation";
import { portableLibraryEntry } from "../src/shared/vault-library";

const entry = (overrides: Partial<LibraryEntry> = {}): LibraryEntry => ({
  track: { id: "yt:dummyVid001", title: "曲", artist: "歌手", youtubeId: "dummyVid001", tags: ["rock"] },
  liked: true, disliked: false, shared: true, plays: 1, skips: 0, addedAt: 1, ...overrides,
});

describe("Spotify provenance", () => {
  it("is not cleared by a user-supplied YouTube link", () => {
    const youtubeId = "dummyVid001";
    const shapes: LibraryEntry[] = [
      entry({ track: { ...entry().track, id: "sp:DummySpotifyTrackId002" }, userYouTubeId: youtubeId }),
      entry({ track: { ...entry().track, spotifyId: "DummySpotifyTrackId002" }, userYouTubeId: youtubeId }),
      entry({ aliasKeys: ["sp:DummySpotifyTrackId002"], userYouTubeId: youtubeId }),
      entry({ source: "Spotify", userYouTubeId: youtubeId }),
    ];
    for (const shape of shapes) {
      expect(hasRestrictedSpotifyMetadata(shape)).toBe(true);
      expect(friendShare([shape])).toEqual([]);
    }
    expect(hasRestrictedSpotifyMetadata(entry({ userYouTubeId: youtubeId }))).toBe(false);
    expect(friendShare([entry()])).toHaveLength(1);
  });

  it("survives the vault round trip even when only source marks it", () => {
    const portable = portableLibraryEntry(entry({ source: "Spotify", aliasKeys: ["yt:dummyVid001"] }));
    expect(portable.aliasKeys).toEqual(["yt:dummyVid001", "sp:source:yt:dummyVid001"]);
    const [restored] = parseLibrary(JSON.parse(JSON.stringify([portable])));
    expect(hasRestrictedSpotifyMetadata(restored)).toBe(true);
    const full = portableLibraryEntry(entry({ source: "Spotify", aliasKeys: Array.from({ length: 16 }, (_, index) => `ta:key${index}`) }));
    expect(full.aliasKeys).toHaveLength(16);
    expect(full.aliasKeys!.some(key => key.startsWith("sp:"))).toBe(true);
    expect(portableLibraryEntry(entry()).aliasKeys).toBeUndefined();
  });
});
