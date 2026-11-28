import { describe, expect, it, vi } from "vitest";
import { createVaultParts, type VaultPartReference } from "../src/offscreen/vault-parts";
import { MAX_AI_SONG_BYTES } from "../src/shared/ai-songs";
import { aiSongTrack } from "../src/shared/ai-songs";
import { storeAiSong } from "../src/offscreen/ai-song-store";
import { listAiSongParts } from "../src/offscreen/vault-adapter";
import { createVaultSnapshot, mergeVaultData, parseVaultData, protectVaultChanges } from "../src/shared/vault-data";
import { vaultEntry, vaultLocal } from "./vault-fixtures";

function mockIndexedDb() {
  const data = new Map<string, Uint8Array>();
  const close = vi.fn();
  const createObjectStore = vi.fn();
  let created = false;
  let abortNextWrite = false;
  const database = {
    close, createObjectStore,
    transaction: vi.fn(() => {
      const transaction = {
        oncomplete: () => {}, onabort: () => {}, error: null as Error | null,
        objectStore: vi.fn(() => store),
      };
      const request = <T>(result: () => T, write = false) => {
        const request = { result: undefined as T | undefined };
        queueMicrotask(() => {
          if (write && abortNextWrite) {
            abortNextWrite = false;
            transaction.error = new Error("Mock quota exceeded");
            transaction.onabort();
          } else {
            request.result = result();
            transaction.oncomplete();
          }
        });
        return request;
      };
      const store = {
        put: (bytes: Uint8Array, id: string) => request(() => { data.set(id, bytes.slice()); return id; }, true),
        get: (id: string) => request(() => data.get(id)?.slice()),
        getKey: (id: string) => request(() => data.has(id) ? id : undefined),
      };
      return transaction;
    }),
  };
  const open = vi.fn(() => {
    const request = { result: database, onupgradeneeded: () => {}, onsuccess: () => {} };
    queueMicrotask(() => {
      if (!created) {
        created = true;
        request.onupgradeneeded();
      }
      request.onsuccess();
    });
    return request;
  });
  return {
    factory: { open } as unknown as IDBFactory, open, database,
    abortWrite: () => { abortNextWrite = true; },
  };
}

describe("vault parts IndexedDB", () => {
  const abc = new TextEncoder().encode("abc");
  const abcId = "f:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  it("opens lazily and lists only references from the snapshot", async () => {
    const db = mockIndexedDb();
    const parts = createVaultParts(undefined, db.factory);
    expect(parts.list({})).toEqual([]);
    expect(db.open).not.toHaveBeenCalled();
    const ref = await parts.put(abc);
    expect(ref).toEqual({ id: abcId, size: 3 });
    expect(parts.list({})).toEqual([]);
    const withReferences = createVaultParts((state: { audio: VaultPartReference[] }) => state.audio, db.factory);
    expect(withReferences.list({ audio: [ref] })).toEqual([ref]);
    expect(await withReferences.has(abcId)).toBe(true);
    expect(await withReferences.read(abcId)).toEqual(abc);
    expect(db.open).toHaveBeenCalledWith("tc-jukebox-parts", 1);
    expect(db.database.createObjectStore).toHaveBeenCalledExactlyOnceWith("parts");
    expect(db.database.close).toHaveBeenCalledTimes(3);
  });

  it("validates size and content ID, supports retries and reports missing data", async () => {
    const db = mockIndexedDb();
    const parts = createVaultParts(undefined, db.factory);
    expect(await parts.read(abcId)).toBeNull();
    expect(await parts.has(abcId)).toBe(false);
    await expect(parts.write("f:invalid", abc)).rejects.toThrow("Invalid vault part ID");
    await expect(parts.write(abcId, new Uint8Array([0]))).rejects.toThrow("does not match");
    await expect(parts.put(new Uint8Array(MAX_AI_SONG_BYTES + 1))).rejects.toThrow("too large");
    db.abortWrite();
    await expect(parts.write(abcId, abc)).rejects.toThrow("Mock quota exceeded");
    expect(await parts.has(abcId)).toBe(false);
    await parts.write(abcId, abc);
    await parts.write(abcId, abc);
    expect(await parts.read(abcId)).toEqual(abc);
  });

  it("stores generated audio by hash and lists only the live attachments from the vault snapshot", async () => {
    const db = mockIndexedDb();
    const parts = createVaultParts(undefined, db.factory);
    const bytes = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]);
    const song = await storeAiSong(bytes, { title: "試験曲", prompt: "短い音楽", model: "mock-music" }, () => true, parts);
    expect(song).toMatchObject({ title: "試験曲", prompt: "短い音楽", model: "mock-music", bytes: 12, mime: "audio/wav", visibility: "private" });
    expect(song.id).toBe(`ai:${song.partId.slice(2)}`);
    expect(await parts.read(song.partId)).toEqual(bytes);
    const data = vaultLocal();
    const track = aiSongTrack(song);
    data.library = [{ ...vaultEntry(), track, shared: true }];
    data.playlists.items.demo = { id: "demo", name: "試験リスト", tracks: [track], createdAt: 1, updatedAt: 1 };
    data.aiSongs = { items: { [song.id]: song }, deleted: {} };
    const snapshot = parseVaultData(createVaultSnapshot(data));
    expect(snapshot.library[0]).toMatchObject({ track, shared: false });
    expect(snapshot.playlists.items.demo.tracks).toEqual([track]);
    expect(listAiSongParts(snapshot)).toEqual([{ id: song.partId, size: bytes.length }]);
    const deleted = { ...snapshot, aiSongs: { items: {}, deleted: { [song.id]: song.updatedAt } } };
    expect(listAiSongParts(mergeVaultData(snapshot, deleted))).toEqual([]);
    const renamed = { ...snapshot, aiSongs: { items: { [song.id]: { ...song, title: "更新", updatedAt: song.updatedAt + 1 } }, deleted: {} } };
    expect(protectVaultChanges(snapshot, renamed, deleted).aiSongs).toEqual(renamed.aiSongs);
  });
});
