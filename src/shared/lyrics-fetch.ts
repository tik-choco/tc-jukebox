import { diagnosticFetch } from "./diagnostic-fetch";
import { createRateQueue } from "./metadata";
import { closestLyrics, validateLyrics } from "./lyrics-response";
import type { LyricsData } from "./lyrics-types";

const MAX_RESPONSE_BYTES = 2_000_000;

async function readResponse(response: Response, controller: AbortController): Promise<string> {
  if (Number(response.headers.get("Content-Length")) > MAX_RESPONSE_BYTES) {
    controller.abort();
    void response.body?.cancel().catch(() => {});
    throw new Error("lyrics response too large");
  }
  if (!response.body) throw new Error("invalid lyrics response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        controller.abort();
        void reader.cancel().catch(() => {});
        throw new Error("lyrics response too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export interface LyricsMetadata { title: string; artist: string; album: string; duration: number }
export function createLyricsFetcher(options: { fetchImpl?: typeof fetch; version: string; now?: () => number;
  sleep?: (ms: number) => Promise<void>; allowed: () => Promise<boolean> }) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const queue = createRateQueue(0, now, sleep);
  let nextStart = 0;
  async function request(path: string, params: URLSearchParams, signal: AbortSignal, current: () => boolean): Promise<unknown> {
    return queue(async () => {
      const wait = nextStart - now();
      if (wait > 0) await sleep(wait);
      if (signal.aborted || !current() || !await options.allowed() || signal.aborted || !current()) throw new Error("disabled");
      const timeout = AbortSignal.timeout(8000);
      const controller = new AbortController();
      const combined = AbortSignal.any([signal, timeout, controller.signal]);
      nextStart = now() + 1000;
      const response = await diagnosticFetch(`https://lrclib.net/api/${path}?${params}`, {
        headers: { "Lrclib-Client": `TC Jukebox (${options.version}; https://github.com/tik-choco/tc-jukebox)` },
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: combined,
      }, options.fetchImpl ?? fetch);
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error("lyrics request failed");
      const text = await readResponse(response, controller);
      return JSON.parse(text) as unknown;
    });
  }
  return async (metadata: LyricsMetadata, signal: AbortSignal, current: () => boolean = () => true): Promise<LyricsData | undefined> => {
    const params = new URLSearchParams({ track_name: metadata.title, artist_name: metadata.artist,
      album_name: metadata.album, duration: String(metadata.duration) });
    const raw = await request("get", params, signal, current);
    let match = validateLyrics(raw);
    if (raw !== undefined && !match) throw new Error("invalid lyrics response");
    if (!match) {
      params.delete("duration");
      const results = await request("search", params, signal, current);
      if (results !== undefined && !Array.isArray(results)) throw new Error("invalid lyrics search");
      match = closestLyrics(results, metadata.title, metadata.artist, metadata.duration);
    }
    if (!match || (!match.syncedLyrics && !match.plainLyrics)) return;
    return { syncedLyrics: match.syncedLyrics, plainLyrics: match.plainLyrics };
  };
}
