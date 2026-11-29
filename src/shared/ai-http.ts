import { diagnosticFetch } from "./diagnostic-fetch";
import { AI_RESPONSE_LIMIT } from "./ai-tagging";
import { normalizeAiBaseUrl } from "./ai-config";
import type { AiMessage } from "./ai-config";
import { MistaiError } from "@tik-choco/mistai";
import { isMistlOriginDenied, MistlOriginNotAllowedError } from "./ai-errors";

export interface AiHttpConfig {
  baseUrl: string;
  apiKey?: string;
}

async function aiJson(path: string, config: AiHttpConfig, init: RequestInit, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<unknown> {
  const baseUrl = normalizeAiBaseUrl(config.baseUrl);
  if (!baseUrl) throw new MistaiError("ENDPOINT_NOT_CONFIGURED", "");
  const apiKey = config.apiKey?.trim();
  if (apiKey && (apiKey.length > 4_096 || /[\r\n]/.test(apiKey))) throw new MistaiError("UPSTREAM_REQUEST_FAILED", "");
  const timeout = AbortSignal.timeout(60_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    requestSignal.throwIfAborted();
    const response = await diagnosticFetch(`${baseUrl}/${path}`, {
      ...init, signal: requestSignal, redirect: "error", credentials: "omit",
      headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    }, fetchImpl);
    requestSignal.throwIfAborted();
    if (!response.ok) {
      if (await isMistlOriginDenied(response, baseUrl, requestSignal)) throw new MistlOriginNotAllowedError();
      throw new MistaiError("UPSTREAM_HTTP_ERROR", "");
    }
    const limit = path === "models" ? 1_048_576 : AI_RESPONSE_LIMIT * 4;
    if (Number(response.headers.get("content-length")) > limit || !response.body) {
      throw new MistaiError("UPSTREAM_BAD_RESPONSE", "");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > limit) throw new MistaiError("UPSTREAM_BAD_RESPONSE", "");
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    requestSignal.throwIfAborted();
    try { return JSON.parse(text); }
    catch { throw new MistaiError("UPSTREAM_BAD_RESPONSE", ""); }
  } catch (error) {
    // Upstream error strings can contain credentials or response bodies.
    if (requestSignal.aborted) {
      throw new MistaiError(timeout.aborted && requestSignal.reason === timeout.reason ? "REQUEST_TIMEOUT" : "UPSTREAM_REQUEST_FAILED", "");
    }
    if (error instanceof MistlOriginNotAllowedError) throw new MistlOriginNotAllowedError();
    throw new MistaiError(error instanceof MistaiError ? error.code : "UPSTREAM_REQUEST_FAILED", "");
  }
}

export async function listAiModels(config: AiHttpConfig, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string[]> {
  const raw = await aiJson("models", config, { method: "GET" }, fetchImpl, signal);
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { data?: unknown }).data)) {
    throw new MistaiError("UPSTREAM_BAD_RESPONSE", "");
  }
  const data = (raw as { data: unknown[] }).data;
  return [...new Set(data.slice(0, 2_000).flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const id = (item as { id?: unknown }).id;
    return typeof id === "string" && id.trim() && id.length <= 200 ? [id.trim()] : [];
  }))];
}

export async function requestAiHttp(config: AiHttpConfig & { model: string; reasoningEffort?: string }, messages: AiMessage[], fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string> {
  if (!config.model?.trim() || config.model.length > 200) throw new MistaiError("MODEL_LIST_EMPTY", "");
  const raw = await aiJson("chat/completions", config, {
    method: "POST", body: JSON.stringify({ model: config.model.trim(), messages, stream: false, reasoning_effort: config.reasoningEffort ?? "none" }),
  }, fetchImpl, signal);
  const data = raw as { choices?: { message?: { content?: unknown } }[] } | null;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.length > AI_RESPONSE_LIMIT) throw new MistaiError("UPSTREAM_BAD_RESPONSE", "");
  return content;
}
