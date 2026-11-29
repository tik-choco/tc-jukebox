import { diagnosticFetch } from "../shared/diagnostic-fetch";
import { formatMistaiError, MESSAGES_JA, OaiTunnelClient } from "@tik-choco/mistai";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { createSharedMistaiNode } from "@tik-choco/mistseed";
import { normalizeAiBaseUrl } from "../shared/ai-config";
import type { AiSettings } from "../shared/ai-config";
import { AiSongResponseError, MAX_AI_AUDIO_BYTES } from "../shared/ai-song-response";
import { readCompositionSse } from "./ai-composition-sse";

export const COMPOSITION_TIMEOUT_MS = 300_000;
const MAX_JSON_BYTES = Math.ceil(MAX_AI_AUDIO_BYTES / 3) * 4 + 1_048_576;
export interface CompositionRoomResponse { status: number; body: string }
export type CompositionRoomRequest = (roomId: string, request: {
  path: string; method: "GET" | "POST"; contentType: string; body?: string;
}, signal: AbortSignal) => Promise<CompositionRoomResponse>;

/** A dedicated tunnel shares mistseed's node and allows the full composition deadline. */
export function compositionRoomTransport(ensureRoomNode?: (signal: AbortSignal) => Promise<unknown>): { request: CompositionRoomRequest; disconnect(): void } {
  let tunnel: OaiTunnelClient | undefined;
  return {
    request: async (room, request, signal) => {
      signal.throwIfAborted();
      await ensureRoomNode?.(signal);
      signal.throwIfAborted();
      tunnel ??= new OaiTunnelClient({ createNode: createSharedMistaiNode,
        nodeIdStorageKey: "tc-jukebox-ai-tunnel", requestTimeoutMs: COMPOSITION_TIMEOUT_MS });
      const current = tunnel;
      const cancel = () => current.disconnect();
      signal.addEventListener("abort", cancel, { once: true });
      try { return await current.request(room, request); }
      finally { signal.removeEventListener("abort", cancel); }
    },
    disconnect: () => { tunnel?.disconnect(); tunnel = undefined; },
  };
}

async function readCompositionJson(settings: AiSettings, path: "/models" | "/chat/completions", body: unknown,
  signal: AbortSignal, fetchImpl: typeof fetch, roomRequest: CompositionRoomRequest): Promise<unknown> {
  const method = path === "/models" ? "GET" : "POST";
  const json = body === undefined ? undefined : JSON.stringify(body);
  if (settings.mode === "room") {
    networkDiagnostics.record("p2p", "info", () => ({ event: "request", room: "AI" }));
    const response = await roomRequest(settings.roomId, { path, method, contentType: "application/json", body: json }, signal);
    signal.throwIfAborted();
    if (response.status < 200 || response.status >= 300 || response.body.length > MAX_JSON_BYTES) throw new Error();
    return JSON.parse(response.body);
  }
  const base = normalizeAiBaseUrl(settings.baseUrl);
  if (!base) throw new Error();
  const response = await diagnosticFetch(`${base}${path}`, { method, body: json, signal, redirect: "error", credentials: "omit",
    headers: { "Content-Type": "application/json", ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}) } }, fetchImpl);
  if (!response.ok || !response.body) throw new Error();
  if (path === "/chat/completions" && response.headers.get("content-type")?.includes("text/event-stream")) {
    return readCompositionSse(response, signal);
  }
  const limit = path === "/models" ? 1_048_576 : MAX_JSON_BYTES;
  if (Number(response.headers.get("content-length")) > limit) throw new Error();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new Error();
      text += decoder.decode(chunk.value, { stream: true });
    }
    signal.throwIfAborted();
    return JSON.parse(text + decoder.decode());
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function compositionJson(settings: AiSettings, path: "/models" | "/chat/completions", body: unknown,
  signal: AbortSignal, fetchImpl: typeof fetch, roomRequest: CompositionRoomRequest): Promise<unknown> {
  try { return await readCompositionJson(settings, path, body, signal, fetchImpl, roomRequest); }
  catch (error) {
    if (error instanceof AiSongResponseError) throw error;
    throw new Error(formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"));
  }
}
