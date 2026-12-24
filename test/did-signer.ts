import { createDidIdentity, didSignerFromIdentity } from "@tik-choco/mistseed/identity";
import type { DidSigner } from "@tik-choco/mistseed/identity";

/** A new DID as the app holds it: without the private key. */
export async function createDidSigner(): Promise<DidSigner> {
  return didSignerFromIdentity(await createDidIdentity());
}
