import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { ensureNode, networkEnabled } from "@tik-choco/mistseed";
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
  const nodeReady = async (): Promise<boolean> => {
    if (!networkEnabled()) return false;
    try { await ensureNode(); } catch { return false; }
    return networkEnabled() && isCurrent();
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
      if (!await nodeReady()) throw new AppError("errAiSongShareStorageUnavailable");
      return storage_add("tc-shared", bytes);
    },
    retrieve: async (cid, signal) => {
      if (signal?.aborted || !await nodeReady() || signal?.aborted) return null;
      try {
        const bytes = await storage_get(cid);
        return isCurrent() && !signal?.aborted ? bytes ?? null : null;
      } catch { return null; /* Pair room fragments remain available. */ }
    },
  });
}
