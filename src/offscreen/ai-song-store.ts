import type { AiSong } from "../shared/ai-songs";
import { AppError } from "../shared/app-error";
import { validateAiAudio } from "../shared/ai-song-response";
import type { AiSongInternalRequest, AiSongReply } from "../shared/ai-song-messages";
import { createVaultParts } from "./vault-parts";
import { readAiSongRecord } from "./ai-song-context";

export async function getAiSong(id: string): Promise<AiSong | undefined> {
  return readAiSongRecord(id);
}

export async function storeAiSong(bytes: Uint8Array, metadata: Pick<AiSong, "title" | "prompt" | "model" | "source">,
  isCurrent = () => true, parts = createVaultParts(undefined, undefined, isCurrent)): Promise<AiSong> {
  const mime = validateAiAudio(bytes);
  const part = await parts.put(bytes);
  if (!isCurrent()) throw new AppError("errAiSongStoreStopped");
  const now = Date.now();
  return { ...metadata, id: `ai:${part.id.slice(2)}`, partId: part.id, bytes: part.size,
    mime, createdAt: now, updatedAt: now, visibility: "private" };
}

async function send(request: AiSongInternalRequest): Promise<void> {
  const response: AiSongReply | undefined = await chrome.runtime.sendMessage(request);
  if (!response?.ok) throw new AppError("errAiSongFriendSyncFailed");
}

export async function saveReceivedAiSong(did: string, name: string,
  offer: { id: string; title: string; mime: string; sha256: string; bytes: number },
  bytes: Uint8Array, isCurrent = () => true, reoffer = false): Promise<void> {
  const mime = validateAiAudio(bytes);
  if (offer.bytes !== bytes.byteLength || mime !== offer.mime || offer.id !== `ai:${offer.sha256}`) {
    throw new AppError("errAiSongFriendInvalidFormat");
  }
  const partId = `f:${offer.sha256}`;
  await createVaultParts(undefined, undefined, isCurrent).write(partId, bytes);
  if (!isCurrent()) throw new AppError("errAiSongStoreStopped");
  const now = Date.now();
  const song: AiSong = { id: offer.id, title: offer.title, model: "", prompt: "", source: { did, name, id: offer.id, title: offer.title },
    bytes: bytes.byteLength, partId, mime, visibility: "private", createdAt: now, updatedAt: now };
  await send({ target: "background", type: "ai-song-received", song, reoffer });
}

export async function revokeReceivedAiSong(did: string, id: string): Promise<void> {
  await send({ target: "background", type: "ai-song-revoked", did, id });
}
