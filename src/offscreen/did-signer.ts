import { ensureSharedDidIdentity } from "@tik-choco/mistseed";
import { didSignerFromIdentity } from "@tik-choco/mistseed/identity";
import type { DidSigner } from "@tik-choco/mistseed/identity";

/**
 * The only place that reads the private key. Everything else gets a signer around a non-extractable key.
 * The key itself is still stored as plaintext in `storage`: shared storage replicates blobs, so no backend is passed.
 */
export async function loadDidSigner(storage: Storage): Promise<DidSigner> {
  return didSignerFromIdentity(await ensureSharedDidIdentity({ app: "tc-jukebox", storage }));
}
