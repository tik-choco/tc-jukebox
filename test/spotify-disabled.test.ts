import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyLibraryUrl } from "../src/shared/library-add";
import { getBuiltInSpotifyClientId, isSpotifyEnabled, resolveSpotifyClientId } from "../src/shared/spotify-config";

const clientId = "00000000000000000000000000000000";
const spotifyTrack = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC";

afterEach(() => vi.unstubAllGlobals());

describe("Spotify enabled (test default)", () => {
  it("keeps the Spotify path when the build defines nothing", () => {
    expect(isSpotifyEnabled()).toBe(true);
    expect(resolveSpotifyClientId(` ${clientId} `)).toBe(clientId);
    expect(classifyLibraryUrl(spotifyTrack)).toEqual({ kind: "spotify", url: spotifyTrack });
  });

  it("uses the embedded Client ID when no custom one is set", () => {
    vi.stubGlobal("__SPOTIFY_ENABLED__", true);
    vi.stubGlobal("__SPOTIFY_CLIENT_ID__", clientId);
    expect(getBuiltInSpotifyClientId()).toBe(clientId);
    expect(resolveSpotifyClientId("")).toBe(clientId);
  });
});

describe("Spotify disabled build", () => {
  it("ignores both the embedded and the user-supplied Client ID", () => {
    vi.stubGlobal("__SPOTIFY_ENABLED__", false);
    vi.stubGlobal("__SPOTIFY_CLIENT_ID__", clientId);
    expect(isSpotifyEnabled()).toBe(false);
    expect(getBuiltInSpotifyClientId()).toBe("");
    expect(resolveSpotifyClientId("")).toBe("");
    expect(resolveSpotifyClientId(clientId)).toBe("");
  });

  it("treats Spotify links as an unsupported site", () => {
    vi.stubGlobal("__SPOTIFY_ENABLED__", false);
    expect(classifyLibraryUrl(spotifyTrack)).toEqual({ kind: "error", error: "unsupportedSite" });
    expect(classifyLibraryUrl("https://open.spotify.com/artist/4uLU6hMCjMI75M1A2tKUQC")).toEqual({ kind: "error", error: "unsupportedSite" });
    expect(classifyLibraryUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ").kind).toBe("youtube");
  });

  it("does not accept Spotify as a now-playing source", async () => {
    vi.stubGlobal("__SPOTIFY_ENABLED__", false);
    vi.stubGlobal("chrome", { runtime: { id: "extension" } });
    const { nowPlayingPage, nowPlayingSource } = await import("../src/background/listened");
    const sender = (origin: string) => ({ id: "extension", tab: { id: 1, url: origin }, frameId: 0, origin }) as chrome.runtime.MessageSender;
    expect(nowPlayingPage(sender("https://open.spotify.com"))).toBeUndefined();
    expect(nowPlayingSource(sender("https://open.spotify.com"))).toBeUndefined();
    expect(nowPlayingSource(sender("https://music.apple.com"))).toBe("Apple Music");
    vi.stubGlobal("__SPOTIFY_ENABLED__", true);
    expect(nowPlayingSource(sender("https://open.spotify.com"))).toBe("Spotify");
  });
});
