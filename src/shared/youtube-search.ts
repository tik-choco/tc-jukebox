import { diagnosticFetch } from "./diagnostic-fetch";
import { VIDEO_ID } from "./youtube";

function initialData(html: string): unknown {
  const marker = /(?:var\s+ytInitialData\s*=|(?:window\s*\[\s*["']ytInitialData["']\s*\]|ytInitialData)\s*=)\s*/g;
  for (const match of html.matchAll(marker)) {
    const start = match.index! + match[0].length;
    if (html[start] !== "{") continue;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < html.length; index++) {
      const character = html[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') quoted = false;
      } else if (character === '"') quoted = true;
      else if (character === "{") depth++;
      else if (character === "}" && --depth === 0) {
        try { return JSON.parse(html.slice(start, index + 1)); } catch { break; }
      }
    }
  }
}

/** Search result order is preserved while ad, Shorts and live containers are skipped. */
function firstVideoId(data: unknown, malformedVideo?: () => void): string | undefined {
  const visit = (node: unknown): string | undefined => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) {
        const id = visit(item);
        if (id) return id;
      }
      return;
    }
    const object = node as Record<string, unknown>;
    const renderer = object.videoRenderer as Record<string, unknown> | undefined;
    if (renderer && typeof renderer.videoId === "string" && VIDEO_ID.test(renderer.videoId)) {
      const flags = JSON.stringify([renderer.badges, renderer.thumbnailOverlays, renderer.upcomingEventData, renderer.navigationEndpoint]);
      if (!/BADGE_STYLE_TYPE_LIVE_NOW|"style":"LIVE"|\/shorts\/|"upcomingEventData"|"isLive":true/.test(flags) && !renderer.upcomingEventData) return renderer.videoId;
    } else if (Object.hasOwn(object, "videoRenderer")) malformedVideo?.();
    for (const [key, value] of Object.entries(object)) {
      if (/adSlotRenderer|adPlacementRenderer|promoted|shorts|reel/i.test(key)) continue;
      const id = visit(value);
      if (id) return id;
    }
  };
  return visit(data);
}

export function extractYouTubeVideoId(html: string): string | undefined {
  return firstVideoId(initialData(html));
}

function hasSearchResults(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const contents = (data as Record<string, unknown>).contents;
  if (!contents || typeof contents !== "object") return false;
  const results = (contents as Record<string, unknown>).twoColumnSearchResultsRenderer;
  if (!results || typeof results !== "object") return false;
  const primary = (results as Record<string, unknown>).primaryContents;
  if (!primary || typeof primary !== "object") return false;
  const sections = (primary as Record<string, unknown>).sectionListRenderer;
  return !!sections && typeof sections === "object" && Array.isArray((sections as Record<string, unknown>).contents);
}

export async function resolveYouTubeId(artist: string, title: string, fetchImpl: typeof fetch = fetch): Promise<string | undefined> {
  const query = new URLSearchParams({ search_query: `${artist} ${title}` });
  const response = await diagnosticFetch(`https://www.youtube.com/results?${query}`, { signal: AbortSignal.timeout(10000) }, fetchImpl);
  if (!response.ok) throw new Error(`YouTube search failed (HTTP ${response.status})`);
  const data = initialData(await response.text());
  let malformed = false;
  const id = firstVideoId(data, () => { malformed = true; });
  if (id) return id;
  if (malformed || !hasSearchResults(data)) throw new Error("YouTube search response could not be parsed");
}
