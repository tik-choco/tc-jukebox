import { networkDiagnostics, sanitizeDiagnosticHost } from "./network-diagnostics";
import { isLocalMistlUrl, isMistlOriginDenied } from "./ai-errors";

/** Fixed categories prevent IDs, credentials and search text from entering diagnostics. */
function requestMetadata(resource: RequestInfo | URL, init?: RequestInit) {
  let host = "other";
  let path = "other";
  try {
    const url = new URL(resource instanceof Request ? resource.url : String(resource));
    host = isLocalMistlUrl(url.href) ? "local-endpoint" : url.hostname;
    const pathname = url.pathname.replace(/\/+$/, "");
    if (host === "accounts.spotify.com" && pathname === "/api/token") path = "spotify-token";
    else if (host === "api.spotify.com" && pathname === "/v1/me") path = "spotify-profile";
    else if (host === "api.spotify.com" && pathname === "/v1/me/top/tracks") path = "spotify-top-tracks";
    else if (host === "open.spotify.com" && /^\/embed\/(track|album|playlist)\//.test(pathname)) path = "spotify-embed";
    else if (host === "www.youtube.com" && pathname === "/oembed") path = "youtube-oembed";
    else if (host === "itunes.apple.com" && pathname === "/search") path = "itunes-search";
    else if (host === "musicbrainz.org" && pathname === "/ws/2/artist") path = "musicbrainz-artist";
    else if (host === "musicbrainz.org" && /^\/ws\/2\/recording(?:\/[0-9a-f-]+)?$/.test(pathname)) path = "musicbrainz-recording";
    else if (host === "lrclib.net" && pathname === "/api/get") path = "lyrics-get";
    else if (host === "lrclib.net" && pathname === "/api/search") path = "lyrics-search";
    else if (host === "data.tik-choco.com" && pathname === "/server/relays.json") path = "relay-list";
    else if (pathname.endsWith("/chat/completions")) path = "ai-chat";
    else if (pathname.endsWith("/models")) path = "ai-models";
  } catch { /* Invalid URLs still receive a bounded category. */ }
  const requestedMethod = (init?.method ?? (resource instanceof Request ? resource.method : "GET")).toUpperCase();
  const method = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(requestedMethod) ? requestedMethod : "OTHER";
  return { host: sanitizeDiagnosticHost(host), path, method };
}

function failureReason(error: unknown, signal?: AbortSignal | null): string {
  const name = error instanceof Error ? error.name : "";
  const abortName = signal?.reason instanceof Error ? signal.reason.name : "";
  if (name === "TimeoutError" || abortName === "TimeoutError") return "timeout";
  if (name === "AbortError" || signal?.aborted) return "aborted";
  // Fetch deliberately exposes the same TypeError for network and CORS failures.
  return error instanceof TypeError ? "network-or-cors" : "network-error";
}

async function measuredFetch(resource: RequestInfo | URL, init: RequestInit | undefined, fetchImpl: typeof fetch): Promise<Response> {
  const generation = networkDiagnostics.generation;
  const started = performance.now();
  const metadata = requestMetadata(resource, init);
  const record = (statusCode: number | undefined, reason: string) => {
    if (!networkDiagnostics.enabled || networkDiagnostics.generation !== generation) return;
    networkDiagnostics.record("http", reason === "ok" ? "info" : "warn", () => ({
      event: "request", ...metadata, ...(statusCode === undefined ? {} : { statusCode }),
      durationMs: Math.round(performance.now() - started), reason,
    }));
  };
  try {
    const response = await fetchImpl(resource, init);
    const originDenied = await isMistlOriginDenied(response, resource instanceof Request ? resource.url : String(resource), init?.signal ?? undefined);
    record(response.status, originDenied ? "origin-not-allowed" : response.ok ? "ok" : response.status >= 500 ? "http-5xx"
      : response.status >= 400 ? "http-4xx" : "http-status");
    return response;
  } catch (error) {
    record(undefined, failureReason(error, init?.signal ?? (resource instanceof Request ? resource.signal : undefined)));
    throw error;
  }
}

/** The disabled branch preserves the fetch promise and does no timing or URL work. */
export function diagnosticFetch(resource: RequestInfo | URL, init?: RequestInit, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!networkDiagnostics.enabled) return fetchImpl(resource, init);
  return measuredFetch(resource, init, fetchImpl);
}
