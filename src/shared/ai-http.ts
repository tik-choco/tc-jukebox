import { diagnosticFetch } from "./diagnostic-fetch";
import { AI_RESPONSE_LIMIT } from "./ai-tagging";
import { normalizeAiBaseUrl } from "./ai-config";
import type { AiMessage } from "./ai-config";
import { formatMistaiError, MESSAGES_JA } from "@tik-choco/mistai";

export interface AiHttpConfig {
  baseUrl: string;
  apiKey?: string;
}

async function aiJson(path: string, config: AiHttpConfig, init: RequestInit, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<unknown> {
  const baseUrl = normalizeAiBaseUrl(config.baseUrl);
  if (!baseUrl) throw new Error("AI API の URL を確認してください。");
  const apiKey = config.apiKey?.trim();
  if (apiKey && (apiKey.length > 4_096 || /[\r\n]/.test(apiKey))) throw new Error("AI API キーを確認してください。");
  try {
    signal?.throwIfAborted();
    const response = await diagnosticFetch(`${baseUrl}/${path}`, {
      ...init, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000), redirect: "error", credentials: "omit",
      headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    }, fetchImpl);
    if (!response.ok) throw new Error();
    const limit = path === "models" ? 1_048_576 : AI_RESPONSE_LIMIT * 4;
    if (Number(response.headers.get("content-length")) > limit) throw new Error();
    if (!response.body) throw new Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > limit) throw new Error();
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    return JSON.parse(text);
  } catch {
    // Upstream error strings can contain credentials or response bodies.
    throw new Error(formatMistaiError(undefined, MESSAGES_JA, "AI API に接続できませんでした。URL・モデル・権限を確認してください。"));
  }
}

export async function listAiModels(config: AiHttpConfig, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string[]> {
  const raw = await aiJson("models", config, { method: "GET" }, fetchImpl, signal);
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { data?: unknown }).data)) throw new Error("AI のモデル一覧を読み取れませんでした。");
  const data = (raw as { data: unknown[] }).data;
  return [...new Set(data.slice(0, 2_000).flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const id = (item as { id?: unknown }).id;
    return typeof id === "string" && id.trim() && id.length <= 200 ? [id.trim()] : [];
  }))];
}

export async function requestAiHttp(config: AiHttpConfig & { model: string; reasoningEffort?: string }, messages: AiMessage[], fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string> {
  if (!config.model?.trim() || config.model.length > 200) throw new Error("AI のモデルを選択してください。");
  const raw = await aiJson("chat/completions", config, {
    method: "POST", body: JSON.stringify({ model: config.model.trim(), messages, stream: false, reasoning_effort: config.reasoningEffort ?? "none" }),
  }, fetchImpl, signal);
  const data = raw as { choices?: { message?: { content?: unknown } }[] } | null;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.length > AI_RESPONSE_LIMIT) throw new Error("AI の応答を読み取れませんでした。");
  return content;
}
