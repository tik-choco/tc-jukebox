/**
 * Signed messages between peers: `<TC Signed Envelope v2>\n<message text>`.
 *
 * The transport's sender ID is only a claim by the sender. The envelope binds the sender's DID to the room, both
 * peer IDs, a nonce, the time and the SHA-256 of the text, so a DID counts only for the one message it signed.
 * The text stays outside the envelope because messages may exceed its size limit and contain fractions.
 */
import { createNonceCache, signEnvelope, verifyEnvelope } from "@tik-choco/mistseed/envelope";
import type { NonceCache, PeerEnvelopeV2 } from "@tik-choco/mistseed/envelope";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import { base64url } from "@tik-choco/mistvault";

/** Without a delegation, the envelope and the line break fit even with the longest IDs. */
export const MAX_FRAME_OVERHEAD_BYTES = 1_280;
const MAX_NONCE_SENDERS = 128;
const encoder = new TextEncoder();

export interface FrameRoute {
  /** Envelope type, one for each protocol. */
  type: string;
  room: string;
  /** The transport's sender ID. */
  from: string;
  /** An empty string addresses every peer in the room. */
  to: string;
}

export interface SignedFrame { auth: string; text: string }

export interface FrameReceiver {
  type: string;
  room: string;
  from: string;
  selfPeerId: string;
  selfDid: string;
  nonces: FrameNonces;
  now: number;
}

/** "clock": the sender's and the receiver's clocks differ too much, or the message was delayed. */
export type FrameResult = { did: string; reason?: undefined } | { did?: undefined; reason: "authentication" | "clock" };

/** Remembers accepted messages for each DID, so that one sender cannot use up the space of the others. */
export class FrameNonces {
  private readonly senders = new Map<string, NonceCache>();

  admit(envelope: PeerEnvelopeV2, now: number): boolean {
    let cache = this.senders.get(envelope.fromId);
    if (!cache) {
      if (this.senders.size >= MAX_NONCE_SENDERS) {
        for (const [did, item] of this.senders) {
          item.prune(now);
          if (!item.size) this.senders.delete(did);
        }
        if (this.senders.size >= MAX_NONCE_SENDERS) return false;
      }
      cache = createNonceCache();
      this.senders.set(envelope.fromId, cache);
    }
    return cache.admit(envelope, now) === "admitted";
  }
}

async function digest(text: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))));
}

export async function signFrame(identity: DidIdentity, route: FrameRoute, text: string, ts = Date.now()): Promise<string> {
  const envelope = await signEnvelope(identity, { kind: "peer", type: route.type, roomId: route.room, peerId: route.from,
    toPeerId: route.to || null, ts, body: { sha256: await digest(text) } });
  return `${JSON.stringify(envelope)}\n${text}`;
}

/** Splits a payload without verifying it. Nothing in the result may be trusted before verifyFrame. */
export function parseFrame(payload: unknown, maxTextBytes: number): SignedFrame | undefined {
  const limit = maxTextBytes + MAX_FRAME_OVERHEAD_BYTES;
  try {
    let raw: string;
    if (typeof payload === "string") raw = payload;
    else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
      if (payload.byteLength > limit) return undefined;
      raw = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    } else return undefined;
    if (raw.length > limit) return undefined;
    const end = raw.indexOf("\n");
    return end > 0 && end < MAX_FRAME_OVERHEAD_BYTES ? { auth: raw.slice(0, end), text: raw.slice(end + 1) } : undefined;
  } catch { return undefined; }
}

/**
 * Returns the DID that signed this message for this receiver. `authorize` decides whether that DID may send it;
 * only then does the message use up its nonce. A repeated message is rejected.
 * Delegated keys are rejected: a delegation does not say what it is for, and this app never issues one.
 */
export async function verifyFrame(frame: SignedFrame, receiver: FrameReceiver,
  authorize: (did: string) => boolean | Promise<boolean>): Promise<FrameResult> {
  const { type, room, from, selfPeerId, selfDid, nonces, now } = receiver;
  const verified = await verifyEnvelope(frame.auth, { channel: "peer", roomId: room, senderPeerId: from, selfPeerId, now });
  if (!verified.ok) return { reason: verified.reason === "freshness" ? "clock" : "authentication" };
  const { envelope, leaf: did } = verified;
  return envelope.type === type && envelope.delegation === undefined && did !== selfDid &&
    envelope.body.sha256 === await digest(frame.text) && await authorize(did) && nonces.admit(envelope, now)
    ? { did } : { reason: "authentication" };
}
