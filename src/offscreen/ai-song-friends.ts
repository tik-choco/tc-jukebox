import { nodeStorageBackend } from "@tik-choco/mistseed";
import { AppError } from "../shared/app-error";
import { readAiSongSharingContext } from "./ai-song-context";
import { getAiSong, revokeReceivedAiSong, saveReceivedAiSong } from "./ai-song-store";
import { createVaultParts } from "./vault-parts";
import type { FriendNetwork } from "./friend-network";
import { validSongId } from "./ai-song-wire";
import { SongRevisions } from "./ai-song-revisions";

export function configureSongSharing(network: FriendNetwork, isCurrent: () => boolean,
  storage: Pick<Storage, "getItem" | "setItem">): void {
  const parts = createVaultParts(undefined, undefined, isCurrent);
  const key = (did: string) => `tc-jukebox:ai-song-offered:${did}`;
  const previous = (did: string): string[] => {
    try { const ids: unknown = JSON.parse(storage.getItem(key(did)) ?? "[]"); return Array.isArray(ids) ? ids.filter(validSongId) : []; }
    catch { return []; }
  };
  network.setSongSharing({
    revisions: new SongRevisions(storage),
    previous,
    offered: (did, id) => { if (isCurrent()) storage.setItem(key(did), JSON.stringify([...new Set([...previous(did), id])])); },
    enabled: async () => isCurrent() && (await readAiSongSharingContext()).enabled,
    ids: async () => (await readAiSongSharingContext()).ids,
    get: getAiSong,
    read: id => parts.read(id),
    receive: (did, name, offer, bytes, transferCurrent, reoffer) => saveReceivedAiSong(did, name, offer, bytes,
      () => isCurrent() && transferCurrent() && network.snapshot().friends.some(friend => friend.did === did && friend.online), reoffer),
    revoke: revokeReceivedAiSong,
    store: async bytes => {
      const backend = await nodeStorageBackend();
      if (!backend || !isCurrent()) throw new AppError("errAiSongShareStorageUnavailable");
      return backend.store(bytes);
    },
    retrieve: async (cid, signal) => {
      if (signal?.aborted) return null;
      const backend = await nodeStorageBackend();
      if (!backend || !isCurrent() || signal?.aborted) return null;
      const bytes = await backend.retrieve(cid);
      return isCurrent() && !signal?.aborted ? bytes ?? null : null;
    },
  });
}
