import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import type { AiSongOffscreenRequest, AiSongReply } from "../shared/ai-song-messages";
import { AiSongResponseError } from "../shared/ai-song-response";
import { createAiComposition } from "./ai-composition";
import { readAiSongAiContext } from "./ai-song-context";
import { storeAiSong } from "./ai-song-store";

export function createAiSongRpc(isCurrent: () => boolean, ensureRoomNode: () => Promise<void>) {
  let active: { id: string; consentTarget: string; controller: AbortController } | undefined;
  const cancelled = () => new Error("作曲をキャンセルしました。");
  const composer = createAiComposition({ ensureRoomNode, hasHostPermission: async () => (await readAiSongAiContext()).httpAllowed, async getData() {
    const data = await readAiSongAiContext();
    if (!isCurrent() || (active && aiTarget(data.settings.ai) !== active.consentTarget)) throw cancelled();
    return data;
  } });
  const cancel = () => { active?.controller.abort(); composer.cancel(); };

  async function handle(message: AiSongOffscreenRequest): Promise<AiSongReply> {
    if (!isCurrent()) throw cancelled();
    if (message.type === "ai-song-models") {
      if (active) return { ok: false, error: "作曲が進行中です。" };
      return { ok: true, models: await composer.listModels() };
    }
    if (message.type === "ai-song-cancel") {
      if (active?.id === message.requestId) cancel();
      return { ok: true };
    }
    if (message.type !== "ai-song-compose") return { ok: false, error: "AI 曲の操作が不正です。" };
    if (active) return { ok: false, error: "作曲が進行中です。" };
    const request = { id: message.requestId, consentTarget: message.consentTarget, controller: new AbortController() };
    active = request;
    const stillCurrent = () => isCurrent() && !request.controller.signal.aborted && active === request;
    try {
      const data = await readAiSongAiContext();
      if (!hasAiConsent(data) || aiTarget(data.settings.ai) !== message.consentTarget || !stillCurrent()) throw cancelled();
      const audio = await composer.start(message.model, message.prompt, request.controller.signal);
      if (!stillCurrent()) throw cancelled();
      const song = await storeAiSong(audio.bytes, { title: "無題の AI 曲", prompt: message.prompt, model: message.model }, stillCurrent);
      return { ok: true, song };
    } finally { if (active === request) active = undefined; }
  }

  return {
    cancel,
    async handle(message: AiSongOffscreenRequest): Promise<AiSongReply> {
      try { return await handle(message); }
      catch (error) {
        if (error instanceof AiSongResponseError) return { ok: false, error: error.message, structure: error.structure };
        const reason = error instanceof Error ? error.message : "";
        return { ok: false, error: /^(AI 設定|AI 接続先|AI で作曲|作曲|音声|対応していない)/.test(reason)
          ? reason : "AI 曲の処理に失敗しました。" };
      }
    },
  };
}
