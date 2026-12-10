import { AppError } from "../shared/app-error";
import type { AiSongContextQuery, AiSongContextReply } from "../shared/ai-song-messages";
import type { AiTaskId } from "../shared/ai-config";

async function readContext(request: AiSongContextQuery) {
  const result: AiSongContextReply | undefined = await chrome.runtime.sendMessage({
    target: "background", type: "ai-song-context", ...request,
  });
  if (result?.ok) return result;
  throw new AppError("errAiSongContextFailed");
}

export async function readAiSongAiContext(task: AiTaskId = "composition") {
  const { ai } = await readContext({ scope: "ai", task });
  if (!ai) throw new AppError("errAiSongContextFailed");
  return ai;
}

export async function readAiSongSharingContext() {
  const { sharing } = await readContext({ scope: "sharing" });
  return sharing ?? { enabled: false, ids: [] };
}

export async function readAiSongRecord(id: string) {
  return (await readContext({ scope: "song", id })).song;
}
