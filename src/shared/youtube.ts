import { localizedMessage as t } from "./localized-message";
import { diagnosticFetch } from "./diagnostic-fetch";
import { normalizeTags } from "../core/features";
import { sanitizeArtwork } from "../core/protocol";
import type { Track } from "../core/types";
import { parseVideoTitleDetails } from "./metadata";

export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const EMBED_HOSTS = new Set(["youtube-nocookie.com", "www.youtube-nocookie.com"]);

export function isYouTubeVideoHost(host: string): boolean {
  return host === "youtu.be" || YOUTUBE_HOSTS.has(host) || EMBED_HOSTS.has(host);
}

export function parseYouTubeUrl(input: string): string | undefined {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    if (url.username || url.password || url.port) return;
    const parts = url.pathname.split("/");
    let id: string | null | undefined;
    if (url.hostname === "youtu.be") {
      id = parts[2] ? undefined : parts[1];
    } else if (YOUTUBE_HOSTS.has(url.hostname)) {
      if (url.pathname === "/watch") id = url.searchParams.get("v");
      if ((parts[1] === "shorts" || parts[1] === "embed") && !parts[3]) id = parts[2];
    } else if (EMBED_HOSTS.has(url.hostname) && parts[1] === "embed" && !parts[3]) {
      id = parts[2];
    }
    return id && VIDEO_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export function youtubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function youtubeThumbnail(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

export async function fetchYouTubeTrack(videoId: string, tags: string[] = []): Promise<Track & ReturnType<typeof parseVideoTitleDetails>> {
  if (!VIDEO_ID.test(videoId)) throw new Error(t("youtubeCheckTheYouTubeVideoID"));
  const query = new URLSearchParams({ url: youtubeWatchUrl(videoId), format: "json" });
  const response = await diagnosticFetch(`https://www.youtube.com/oembed?${query}`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(t("youtubeCouldNotGetVideoInformationFromYouTube"));
  const data = await response.json() as { title?: string; author_name?: string; thumbnail_url?: string };
  if (!data.title?.trim()) throw new Error(t("youtubeCouldNotGetTheTrackTitleFromYouTube"));
  return {
    id: `yt:${videoId}`,
    youtubeId: videoId,
    ...parseVideoTitleDetails(data.title.trim(), data.author_name?.trim() ?? ""),
    artwork: sanitizeArtwork(data.thumbnail_url) ?? youtubeThumbnail(videoId),
    tags: normalizeTags(tags),
  };
}
