import { AppError } from "../shared/app-error";
import { createMistVaultTransport } from "@tik-choco/mistvault";
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { createSharedMistaiNode, ensureNode, networkEnabled } from "@tik-choco/mistseed";
import { JUKEBOX_ROOM_ID } from "../core/constants";

/** Each room gets a lease handle over the already configured offscreen node. */
export function createVaultTransport(ensureReady: () => Promise<void>) {
  const storageReady = async (): Promise<void> => {
    try {
      await ensureReady();
      // ensureReady settles once per page, so the node itself is checked on every call.
      if (networkEnabled()) await ensureNode();
    } catch { throw new AppError("vaultErrorStorageUnavailable"); }
    if (!networkEnabled()) throw new AppError("vaultErrorStorageUnavailable");
  };
  const transport = createMistVaultTransport({
    createNode() {
      const handle = createSharedMistaiNode("tc-jukebox-vault");
      const init = handle.init.bind(handle);
      handle.init = async () => { await ensureReady(); await init(); };
      return handle;
    },
    // mistvault names escrow blobs (tc-escrow.bin) and the escrow peer rejects a manifest
    // with any other name as hash_mismatch, so the name must reach mistlib storage as given.
    storageAdd: async (name, bytes) => {
      await storageReady();
      return storage_add(name, bytes);
    },
    storageGet: async cid => {
      await storageReady();
      const bytes = await storage_get(cid).catch(() => undefined);
      if (!bytes?.length) throw new AppError("vaultErrorBackupMissing");
      return bytes;
    },
  });
  const join = transport.join.bind(transport);
  transport.join = async room => {
    if (room === JUKEBOX_ROOM_ID) throw new AppError("vaultErrorGlobalRoom");
    await join(room);
  };
  return transport;
}
