import { localizedMessage as t } from "../shared/localized-message";
import { createMistVaultTransport } from "@tik-choco/mistvault";
import { storage_add } from "@tik-choco/mistlib-web";
import { createSharedMistaiNode, nodeStorageBackend } from "@tik-choco/mistseed";
import type { SharedStorageBackend } from "@tik-choco/mistseed";
import { JUKEBOX_ROOM_ID } from "../core/constants";

/** Each room gets a lease handle over the already configured offscreen node. */
export function createVaultTransport(ensureReady: () => Promise<void>) {
  let backend: Promise<SharedStorageBackend> | undefined;
  const storage = () => backend ??= ensureReady().then(async () => {
    const result = await nodeStorageBackend();
    if (!result) throw new Error(t("vaultErrorStorageUnavailable"));
    return result;
  }).catch(error => { backend = undefined; throw error; });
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
      await storage();
      return storage_add(name, bytes);
    },
    storageGet: async cid => {
      const bytes = await (await storage()).retrieve(cid);
      if (!bytes) throw new Error(t("vaultErrorBackupMissing"));
      return bytes;
    },
  });
  const join = transport.join.bind(transport);
  transport.join = async room => {
    if (room === JUKEBOX_ROOM_ID) throw new Error(t("vaultErrorGlobalRoom"));
    await join(room);
  };
  return transport;
}
