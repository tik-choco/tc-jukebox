import { describe, expect, it, vi } from "vitest";
import { createVaultParts, type VaultPartReference } from "../src/offscreen/vault-parts";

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
    await expect(parts.put(new Uint8Array(parts.maxBytes + 1))).rejects.toThrow("too large");
    db.abortWrite();
    await expect(parts.write(abcId, abc)).rejects.toThrow("Mock quota exceeded");
    expect(await parts.has(abcId)).toBe(false);
    await parts.write(abcId, abc);
    await parts.write(abcId, abc);
    expect(await parts.read(abcId)).toEqual(abc);
  });
});
