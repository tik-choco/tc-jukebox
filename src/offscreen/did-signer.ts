import { ensureSharedDidIdentity } from "@tik-choco/mistseed";
import { didSignerFromIdentity, parseStoredDidIdentity } from "@tik-choco/mistseed/identity";
import type { DidSigner } from "@tik-choco/mistseed/identity";

const IDENTITY_KEY = "tc-jukebox-did-identity-v1";

/**
 * The only place that reads the private key. Everything else gets a signer around a non-extractable key.
 * The key itself is still stored as plaintext in `storage`: shared storage replicates blobs, so no backend is passed.
 */
export async function loadDidSigner(storage: Storage): Promise<DidSigner> {
  // mistseed treats an unreadable record as missing and would replace it with a new DID.
  const saved = storage.getItem(IDENTITY_KEY);
  if (saved !== null && !parseStoredDidIdentity(saved)) throw new Error("Saved DID is unreadable");
  return didSignerFromIdentity(await ensureSharedDidIdentity({ app: "tc-jukebox", storage }));
}
