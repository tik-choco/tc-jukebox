import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import { formatMistaiError, MESSAGES_JA, MistaiError } from "@tik-choco/mistai";
import { AiConsentRequiredError, aiRpcFailure, MistlOriginNotAllowedError } from "../shared/ai-errors";
import type { AiSongOffscreenRequest, AiSongReply } from "../shared/ai-song-messages";
import { AiSongResponseError } from "../shared/ai-song-response";
import { createAiComposition } from "./ai-composition";
import { readAiSongAiContext } from "./ai-song-context";
import { storeAiSong } from "./ai-song-store";

export function createAiSongRpc(isCurrent: () => boolean, ensureRoomNode: () => Promise<void>) {
  let active: { id: string; consentTarget: string; aiRevision?: string; controller: AbortController } | undefined;
  let discovery: { consentTarget?: string; aiRevision?: string } | undefined;
  const cancelled = () => new Error("作曲をキャンセルしました。");
  // Offscreen documents can only use chrome.runtime, so the service worker forwards
  // consent and settings changes as an "ai-approval-changed" message.
  const approvalListeners = new Set<() => void>();
  const composer = createAiComposition({
    ensureRoomNode,
    hasHostPermission: async () => (await readAiSongAiContext()).httpAllowed,
    subscribeApprovalChanges(listener) {
      approvalListeners.add(listener);
      return () => { approvalListeners.delete(listener); };
    },
    async getData() {
      const data = await readAiSongAiContext();
      if (discovery && (discovery.consentTarget !== undefined && aiTarget(data.settings.ai) !== discovery.consentTarget
        || discovery.aiRevision !== undefined && data.aiRevision !== discovery.aiRevision)) throw cancelled();
      if (!isCurrent() || (active && (aiTarget(data.settings.ai) !== active.consentTarget
        || active.aiRevision !== undefined && active.aiRevision !== data.aiRevision))) throw cancelled();
      return data;
    },
  });
  const cancel = () => { active?.controller.abort(); composer.cancel(); };
  const dispose = () => { active?.controller.abort(); composer.dispose(); };

  async function handle(message: AiSongOffscreenRequest): Promise<AiSongReply> {
    if (!isCurrent()) throw cancelled();
    if (message.type === "ai-song-models") {
      if (active || discovery) return { ok: false, error: "作曲またはモデル一覧の取得が進行中です。" };
      discovery = message;
      try {
        const modelEntries = await composer.listModelEntries();
        return { ok: true, models: modelEntries.map(entry => entry.id), modelEntries };
      }
      finally { discovery = undefined; }
    }
    if (message.type === "ai-song-cancel") {
      if (active?.id === message.requestId) cancel();
      return { ok: true };
    }
    if (message.type !== "ai-song-compose") return { ok: false, error: "AI 曲の操作が不正です。" };
    if (active || discovery) return { ok: false, error: "作曲またはモデル一覧の取得が進行中です。" };
    const request = { id: message.requestId, consentTarget: message.consentTarget, aiRevision: message.aiRevision, controller: new AbortController() };
    active = request;
    const stillCurrent = () => isCurrent() && !request.controller.signal.aborted && active === request;
    try {
      const data = await readAiSongAiContext();
      if (!hasAiConsent(data, "composition") || aiTarget(data.settings.ai) !== message.consentTarget
        || message.aiRevision !== undefined && data.aiRevision !== message.aiRevision || !stillCurrent()) throw cancelled();
      const audio = await composer.start(message.model, message.prompt, request.controller.signal, progress => {
        if (!stillCurrent()) return;
        void chrome.runtime.sendMessage({ target: "dashboard", type: "ai-song-progress", requestId: request.id,
          progress: { stage: progress.stage, progress: progress.progress, bytesReceived: progress.bytesReceived } }).catch(() => {});
      });
      if (!stillCurrent()) throw cancelled();
      const song = await storeAiSong(audio.bytes, { title: "無題の AI 曲", prompt: message.prompt, model: message.model }, stillCurrent);
      return { ok: true, song };
    } finally { if (active === request) active = undefined; }
  }

  return {
    cancel,
    dispose,
    approvalChanged() { for (const listener of [...approvalListeners]) listener(); },
    async handle(message: AiSongOffscreenRequest): Promise<AiSongReply> {
      try { return await handle(message); }
      catch (error) {
        if (error instanceof MistlOriginNotAllowedError || error instanceof AiConsentRequiredError || error instanceof MistaiError) {
          return aiRpcFailure(error, "AI 曲の処理に失敗しました。");
        }
        if (error instanceof AiSongResponseError) return { ok: false, error: formatMistaiError(error, MESSAGES_JA), structure: error.structure };
        const reason = error instanceof Error ? error.message : "";
        return { ok: false, error: formatMistaiError(undefined, MESSAGES_JA,
          /^(AI 設定|AI 接続先|AI で作曲|作曲|音声|対応していない)/.test(reason) ? reason : "AI 曲の処理に失敗しました。") };
      }
    },
  };
}
