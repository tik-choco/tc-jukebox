import { DEFAULT_MAX_PART_BYTES, loadAppState } from "@tik-choco/mistvault";
import type { VaultController, VaultAppState } from "@tik-choco/mistvault";
import type { AiSongInternalRequest } from "../shared/ai-song-messages";
import type { AiSongBackup, AiSongs } from "../shared/ai-songs";
import type { VaultData } from "../shared/vault-data";

export async function aiSongBackupStatus(songs: AiSongs | undefined, inventory: VaultAppState | undefined,
  hasPart: (partId: string) => Promise<boolean>): Promise<AiSongBackup> {
  const omitted = new Set(inventory?.omitted ?? []);
  const entries = await Promise.all(Object.values(songs?.items ?? {}).map(async song => {
    if (song.bytes > DEFAULT_MAX_PART_BYTES || (omitted.has(song.partId) && await hasPart(song.partId))) {
      return [song.id, { updatedAt: song.updatedAt, status: "too-large" }] as const;
    }
    const part = inventory?.parts[song.partId];
    if (inventory?.lastSeq && !inventory.dirty && part?.hash === song.partId.slice(2) && part.unreferencedSince === undefined) {
      return [song.id, { updatedAt: song.updatedAt, status: "synced" }] as const;
    }
  }));
  return Object.fromEntries(entries.filter(entry => entry !== undefined));
}

export function subscribeAiSongBackup(controller: VaultController, storage: Storage,
  latest: () => VaultData | undefined, hasPart: (partId: string) => Promise<boolean>): () => void {
  let generation = 0;
  let last: string | undefined;
  let pending = Promise.resolve();
  const listener = () => {
    const current = ++generation;
    pending = pending.then(async () => {
      if (current !== generation) return;
      const view = controller.getView();
      const active = view.mode !== "off" && view.appEnabled;
      const snapshot = latest();
      if (!snapshot && !last) return;
      const songs = snapshot?.aiSongs;
      const inventory = active ? loadAppState("tc-jukebox", storage) : undefined;
      const backup = await aiSongBackupStatus(songs, inventory, hasPart);
      const serialized = JSON.stringify(backup);
      if (current !== generation || serialized === last) return;
      const request: AiSongInternalRequest = { target: "background", type: "ai-song-backup", backup };
      const reply = await chrome.runtime.sendMessage(request);
      if (reply?.ok) last = serialized;
    }).catch(() => {});
  };
  listener();
  const unsubscribe = controller.subscribe(listener);
  return () => { generation++; unsubscribe(); };
}
