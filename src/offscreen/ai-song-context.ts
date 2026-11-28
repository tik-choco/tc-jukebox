import type { AiSongContextQuery, AiSongContextReply } from "../shared/ai-song-messages";

async function readContext(request: AiSongContextQuery) {
  const result: AiSongContextReply | undefined = await chrome.runtime.sendMessage({
    target: "background", type: "ai-song-context", ...request,
  });
  if (result?.ok) return result;
  throw new Error("AI 曲の設定を取得できませんでした。");
}

export async function readAiSongAiContext() {
  const { ai } = await readContext({ scope: "ai" });
  if (!ai) throw new Error("AI 曲の設定を取得できませんでした。");
  return ai;
}

export async function readAiSongSharingContext() {
  const { sharing } = await readContext({ scope: "sharing" });
  return sharing ?? { enabled: false, ids: [] };
}

export async function readAiSongRecord(id: string) {
  return (await readContext({ scope: "song", id })).song;
}
