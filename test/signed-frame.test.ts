import { beforeAll, describe, expect, it } from "vitest";
import { createDidIdentity, didSignerFromIdentity, signDelegation } from "@tik-choco/mistseed/identity";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import { signEnvelope } from "@tik-choco/mistseed/envelope";
import { base64url } from "@tik-choco/mistvault";
import { FrameNonces, MAX_FRAME_OVERHEAD_BYTES, parseFrame, signFrame, verifyFrame } from "../src/core/signed-frame";
import type { FrameReceiver } from "../src/core/signed-frame";

let alice: DidIdentity, bob: DidIdentity;
beforeAll(async () => { [alice, bob] = await Promise.all([createDidIdentity(), createDidIdentity()]); });

const NOW = Date.UTC(2026, 0, 1);
const TEXT = '{"text":"改行\\nと 0.5"}';
const route = { type: "tc-jukebox:test", room: "dummy-room", from: "alice-peer", to: "bob-peer" };
const receiver = (change: Partial<FrameReceiver> = {}): FrameReceiver => ({ type: route.type, room: route.room, from: route.from,
  selfPeerId: "bob-peer", selfDid: bob.did, nonces: new FrameNonces(), now: NOW, ...change });
const sign = async (change: Partial<typeof route> = {}, ts = NOW) =>
  signFrame(await didSignerFromIdentity(alice), { ...route, ...change }, TEXT, ts);
const verify = (payload: string, change: Partial<FrameReceiver> = {}, authorize: (did: string) => boolean = () => true) =>
  verifyFrame(parseFrame(payload, 1_000)!, receiver(change), authorize);
const rejected = { reason: "authentication" };

describe("signed frames", () => {
  it("returns the signer of a direct or broadcast message and leaves the text unchanged", async () => {
    for (const to of ["bob-peer", ""]) {
      const payload = await sign({ to });
      for (const form of [payload, new TextEncoder().encode(payload), new TextEncoder().encode(payload).buffer]) {
        expect(parseFrame(form, 1_000)?.text).toBe(TEXT);
      }
      expect(await verify(payload)).toEqual({ did: alice.did });
    }
  });

  it("rejects another room, sender, recipient or protocol", async () => {
    const payload = await sign();
    expect(await verify(payload, { room: "other-room" })).toEqual(rejected);
    expect(await verify(payload, { from: "mallory-peer" })).toEqual(rejected);
    expect(await verify(payload, { selfPeerId: "carol-peer" })).toEqual(rejected);
    expect(await verify(payload, { type: "tc-jukebox:other" })).toEqual(rejected);
    expect(await verify(payload, { selfDid: alice.did })).toEqual(rejected);
  });

  it("rejects a changed text and an envelope moved to another text", async () => {
    const payload = await sign();
    expect(await verify(payload + " ")).toEqual(rejected);
    expect(await verify(payload.replace("0.5", "0.6"))).toEqual(rejected);
    expect(await verify(payload.replace(alice.did, bob.did))).toEqual(rejected);
  });

  it("accepts a message once and only while it is fresh", async () => {
    const nonces = new FrameNonces();
    const payload = await sign();
    expect(await verify(payload, { nonces })).toEqual({ did: alice.did });
    expect(await verify(payload, { nonces, now: NOW + 60_000 })).toEqual(rejected);
    expect(await verify(payload, { nonces, now: NOW + 120_000 })).toEqual(rejected);
    expect(await verify(payload, { nonces, now: NOW + 120_001 })).toEqual({ reason: "clock" });
    expect(await verify(payload, { now: NOW - 120_001 })).toEqual({ reason: "clock" });
    const both = await sign();
    const results = await Promise.all([verify(both, { nonces }), verify(both, { nonces })]);
    expect(results.filter(result => result.did)).toHaveLength(1);
  });

  it("does not use up the nonce of a message that is not authorized", async () => {
    const nonces = new FrameNonces();
    const payload = await sign();
    expect(await verify(payload, { nonces }, did => did === bob.did)).toEqual(rejected);
    expect(await verify(payload, { nonces }, did => did === alice.did)).toEqual({ did: alice.did });
  });

  it("rejects a delegated key, even with a valid delegation", async () => {
    const delegation = await signDelegation(bob, alice.did, { now: NOW });
    const sha256 = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(TEXT))));
    const envelope = await signEnvelope(alice, { kind: "peer", type: route.type, roomId: route.room, peerId: route.from,
      toPeerId: null, ts: NOW, body: { sha256 }, delegation });
    expect(envelope.personId).toBe(bob.did);
    expect(await verify(`${JSON.stringify(envelope)}\n${TEXT}`, { selfDid: "" })).toEqual(rejected);
  });

  it("rejects unsigned, malformed and oversized payloads, and fits the longest IDs", async () => {
    for (const payload of [undefined, null, {}, "", TEXT, `\n${TEXT}`, new Uint8Array([0xff, 10]),
      "x".repeat(MAX_FRAME_OVERHEAD_BYTES) + "\n", "{}\n" + "x".repeat(1_000 + MAX_FRAME_OVERHEAD_BYTES)]) {
      expect(parseFrame(payload, 1_000)).toBeUndefined();
    }
    expect(await verify(`{}\n${TEXT}`)).toEqual(rejected);
    const id = "x".repeat(128);
    const longest = await sign({ room: id, from: id, to: id });
    expect(new TextEncoder().encode(longest).length - new TextEncoder().encode(TEXT).length).toBeLessThanOrEqual(MAX_FRAME_OVERHEAD_BYTES);
    expect(await verify(longest, { room: id, from: id, selfPeerId: id })).toEqual({ did: alice.did });
  });
});
