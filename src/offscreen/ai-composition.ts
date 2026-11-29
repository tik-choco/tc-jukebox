import type { AiSettings } from "../shared/ai-config";
import { formatMistaiError, MESSAGES_JA } from "@tik-choco/mistai";
import { aiHttpsPermission } from "../shared/ai-config";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import type { AiConsent } from "../shared/ai-consent";
import { AiSongResponseError, musicModels, parseAiSongResponse } from "../shared/ai-song-response";
import { COMPOSITION_TIMEOUT_MS, compositionJson, compositionRoomTransport } from "./ai-composition-transport";
import type { CompositionRoomRequest } from "./ai-composition-transport";

interface CompositionData { consent?: unknown; aiConsent?: AiConsent; settings: { ai: AiSettings }; aiRevision?: string }
interface CompositionDeps {
  getData(): CompositionData | Promise<CompositionData>;
  fetchImpl?: typeof fetch;
  roomRequest?: CompositionRoomRequest;
  ensureRoomNode?: (signal: AbortSignal) => Promise<unknown>;
  hasHostPermission?: (origin: string) => Promise<boolean>;
}

export function compositionBody(model: string, prompt: string, settings?: AiSettings): Record<string, unknown> {
  const streaming = settings?.mode === "http" && /lyria/i.test(model)
    && new URL(settings.baseUrl).hostname === "openrouter.ai";
  if (streaming) return { model, messages: [{ role: "user", content: prompt }],
    modalities: ["text", "audio"], audio: { format: "mp3" }, stream: true };
  return { model, messages: [{ role: "user", content: prompt }], modalities: ["audio"],
    ...(/lyria/i.test(model) ? { audio: { format: "mp3" } } : {}) };
}

export function createAiComposition(deps: CompositionDeps) {
  let active: AbortController | undefined;
  const room = compositionRoomTransport();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const cancelled = () => new Error("作曲をキャンセルしました。");

  async function approved(): Promise<CompositionData> {
    const data = await deps.getData();
    if (!hasAiConsent(data, "composition")) throw new Error("AI 設定と接続先への送信同意を確認してください。");
    const settings = data.settings.ai;
    if (settings.mode === "http") {
      const permission = aiHttpsPermission(settings.baseUrl);
      const allowed = deps.hasHostPermission ?? (origin => chrome.permissions.contains({ origins: [origin] }));
      if (permission && !await allowed(permission)) throw new Error("AI 接続先への権限を設定してください。");
    }
    const latest = await deps.getData();
    if (!hasAiConsent(latest, "composition") || aiTarget(latest.settings.ai) !== aiTarget(settings)
      || latest.aiRevision !== data.aiRevision) throw cancelled();
    return latest;
  }

  async function operation<T>(task: (settings: AiSettings, signal: AbortSignal) => Promise<T>, callerSignal?: AbortSignal): Promise<T> {
    if (active) throw new Error("作曲またはモデル一覧の取得が進行中です。");
    const controller = new AbortController();
    active = controller;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, COMPOSITION_TIMEOUT_MS);
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(timedOut
        ? new Error("作曲が 5 分でタイムアウトしました。") : cancelled()), { once: true });
    });
    const abort = () => controller.abort();
    callerSignal?.addEventListener("abort", abort, { once: true });
    if (callerSignal?.aborted) abort();
    try {
      return await Promise.race([interrupted, (async () => {
        const data = await approved();
        controller.signal.throwIfAborted();
        const target = aiTarget(data.settings.ai);
        if (data.settings.ai.mode === "room" && deps.ensureRoomNode) {
          await deps.ensureRoomNode(controller.signal);
          controller.signal.throwIfAborted();
          const ready = await deps.getData();
          if (!hasAiConsent(ready, "composition") || aiTarget(ready.settings.ai) !== target || ready.aiRevision !== data.aiRevision) throw cancelled();
        }
        const result = await task(data.settings.ai, controller.signal);
        const latest = await deps.getData();
        controller.signal.throwIfAborted();
        if (!hasAiConsent(latest, "composition") || aiTarget(latest.settings.ai) !== target || latest.aiRevision !== data.aiRevision) throw cancelled();
        return result;
      })()]);
    } catch (error) {
      if (error instanceof AiSongResponseError) throw error;
      if (controller.signal.aborted) throw timedOut ? new Error("作曲が 5 分でタイムアウトしました。") : cancelled();
      if (error instanceof Error && /^(AI 設定|AI 接続先|作曲|音声|対応していない)/.test(error.message)) {
        throw new Error(formatMistaiError(error, MESSAGES_JA));
      }
      throw new Error(formatMistaiError(undefined, MESSAGES_JA, "AI で作曲できませんでした。接続先・モデル・応答形式を確認してください。"));
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abort);
      if (active === controller) active = undefined;
    }
  }

  return {
    start(model: string, prompt: string, signal?: AbortSignal) {
      if (!model.trim() || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)) return Promise.reject(new Error("作曲用モデルを選択してください。"));
      if (!prompt.trim() || prompt.length > 500) return Promise.reject(new Error("作曲用プロンプトは 1～500 文字で入力してください。"));
      return operation(async (settings, signal) => parseAiSongResponse(await compositionJson(settings,
        "/chat/completions", compositionBody(model.trim(), prompt.trim(), settings), signal, fetchImpl, deps.roomRequest ?? room.request)), signal);
    },
    listModels() {
      return operation(async (settings, signal) => {
        const raw = await compositionJson(settings, "/models", undefined, signal, fetchImpl, deps.roomRequest ?? room.request) as { data?: { id?: unknown }[] };
        if (!raw || !Array.isArray(raw.data)) throw new Error();
        return musicModels(raw.data.slice(0, 2_000).flatMap(item => typeof item?.id === "string" ? [item.id] : []));
      });
    },
    cancel() { active?.abort(); room.disconnect(); },
  };
}
