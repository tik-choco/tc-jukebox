import { DEFAULT_MAX_PART_BYTES, type VaultParts } from "@tik-choco/mistvault";
import { MAX_AI_SONG_BYTES } from "../shared/ai-songs";

const DATABASE = "tc-jukebox-parts";
const STORE = "parts";
const PART_ID = /^f:[a-f0-9]{64}$/;

export interface VaultPartReference {
  id: string;
  size: number;
}

export interface VaultPartStore<S> extends VaultParts<S> {
  maxBytes: number;
  /** Store generated audio locally and return a reference to place in app data. */
  put(bytes: Uint8Array): Promise<VaultPartReference>;
}

function checkId(id: string): void {
  if (!PART_ID.test(id)) throw new Error("Invalid vault part ID");
}

function copyPart(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.byteLength > MAX_AI_SONG_BYTES) throw new Error("Vault part is too large");
  return new Uint8Array(bytes);
}

async function partId(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `f:${Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function useStore<T>(
  factory: IDBFactory, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>,
  isCurrent = () => true,
): Promise<T> {
  if (!isCurrent()) throw new Error("Vault storage was cleared");
  const database = await openDatabase(factory);
  try {
    if (!isCurrent()) throw new Error("Vault storage was cleared");
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = operation(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("Vault part transaction aborted"));
    });
  } finally {
    database.close();
  }
}

/** Only parts referenced by the snapshot are synchronized. */
export function createVaultParts<S = unknown>(
  list: (state: S) => VaultPartReference[] = () => [], factory?: IDBFactory, isCurrent = () => true,
): VaultPartStore<S> {
  const storePart = (id: string, bytes: Uint8Array<ArrayBuffer>) =>
    useStore(factory ?? indexedDB, "readwrite", store => store.put(bytes, id), isCurrent);
  return {
    list,
    maxBytes: DEFAULT_MAX_PART_BYTES,
    async read(id) {
      checkId(id);
      return await useStore<Uint8Array | undefined>(factory ?? indexedDB, "readonly", store => store.get(id)) ?? null;
    },
    async has(id) {
      checkId(id);
      return await useStore(factory ?? indexedDB, "readonly", store => store.getKey(id)) !== undefined;
    },
    async write(id, bytes) {
      checkId(id);
      const copy = copyPart(bytes);
      if (await partId(copy) !== id) throw new Error("Vault part does not match its ID");
      await storePart(id, copy);
    },
    async put(bytes) {
      const copy = copyPart(bytes);
      const id = await partId(copy);
      await storePart(id, copy);
      return { id, size: copy.byteLength };
    },
  };
}
