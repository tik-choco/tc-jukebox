import { isSpotifyEnabled } from "./spotify-config";
import { parseSpotifyUrl } from "./spotify-url";
import { isYouTubeVideoHost, parseYouTubeUrl } from "./youtube";

export type LibraryUrlError = "empty" | "invalidUrl" | "unsupportedSite" | "youtubeVideo" | "spotifyType";
type LibraryUrl =
  | { kind: "youtube"; url: string; id: string }
  | { kind: "spotify"; url: string }
  | { kind: "error"; error: LibraryUrlError };

export function classifyLibraryUrl(input: string): LibraryUrl {
  const url = input.trim();
  if (!url) return { kind: "error", error: "empty" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: "error", error: "invalidUrl" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { kind: "error", error: "invalidUrl" };

  if (isYouTubeVideoHost(parsed.hostname)) {
    const id = parseYouTubeUrl(url);
    return id ? { kind: "youtube", url, id } : { kind: "error", error: "youtubeVideo" };
  }
  if (parsed.hostname === "open.spotify.com" && isSpotifyEnabled()) {
    return parseSpotifyUrl(url) ? { kind: "spotify", url } : { kind: "error", error: "spotifyType" };
  }
  return { kind: "error", error: "unsupportedSite" };
}

export type LibraryAddError = LibraryUrlError | "youtubeLookup" | "spotifyLookup" | "save" | "connection" | "detailsPending";
export type LibraryAddResult =
  | { ok: true }
  | { ok: false; libraryAddError: LibraryAddError }
  | { ok: false; libraryAddError: "duplicate"; trackId: string };

export type LibraryAddDetailsFailure = { type: "library-add-details-failed"; submissionId: string };
