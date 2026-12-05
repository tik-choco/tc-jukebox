import { fromBase64url } from "@tik-choco/mistvault";
import { isEd25519DidKey } from "@tik-choco/mistseed/identity";
import { parseWireDelegation } from "@tik-choco/mistseed/peer";
import type { PeerDidProof } from "@tik-choco/mistseed/peer";

export function decodeBase64url(value: unknown): Uint8Array | undefined {
  if (typeof value !== "string") return undefined;
  try { return fromBase64url(value); } catch { return undefined; }
}

/** Shape check only; verify the signature with verifyPeerProof before trusting the DID. */
export function parseProof(value: unknown): PeerDidProof | undefined {
  if (!value || typeof value !== "object") return undefined;
  const m = value as Record<string, unknown>;
  if (typeof m.did !== "string" || m.did.length > 128 || !isEd25519DidKey(m.did) ||
    typeof m.didSig !== "string" || m.didSig.length !== 86 || !decodeBase64url(m.didSig)) return undefined;
  const delegation = m.delegation === undefined ? undefined : parseWireDelegation(m.delegation);
  if (m.delegation !== undefined && !delegation) return undefined;
  return { did: m.did, didSig: m.didSig, ...(delegation ? { delegation } : {}) };
}
