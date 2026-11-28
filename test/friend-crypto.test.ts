import { beforeAll, describe, expect, it } from "vitest";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import {
  createFriendExchangeKey, deriveFriendApprovalKey, importFriendPairKey, MAX_FRIEND_PLAINTEXT_BYTES,
  openFriendPayload, sealFriendPayload, signFriendKeyOffer, verifyFriendKeyOffer,
} from "../src/offscreen/friend-crypto";
import type { FriendSealed } from "../src/offscreen/friend-crypto";
import { decodeFriendMessage, MAX_FRIEND_MESSAGE_BYTES, randomSecret, signFriendProof } from "../src/offscreen/friend-protocol";

let alice: DidIdentity;
let bob: DidIdentity;
let aliceKeys: CryptoKeyPair;
let bobKeys: CryptoKeyPair;
const room = "dummy-invite-room";
const from = "dummy-alice-peer";
beforeAll(async () => {
  [alice, bob] = await Promise.all([createDidIdentity(), createDidIdentity()]);
  [aliceKeys, bobKeys] = await Promise.all([createFriendExchangeKey(), createFriendExchangeKey()]);
});

describe("フレンド鍵交換", () => {
  it("一時公開鍵をDID・実ルーム・transport送信元に束縛する", async () => {
    const offer = await signFriendKeyOffer(alice, aliceKeys, room, from);
    const verified = await verifyFriendKeyOffer(offer, room, from, alice.did);
    expect(verified?.algorithm).toEqual({ name: "ECDH", namedCurve: "P-256" });
    expect(aliceKeys.privateKey.extractable).toBe(false);
    expect(await verifyFriendKeyOffer(offer, room + "x", from, alice.did)).toBeUndefined();
    expect(await verifyFriendKeyOffer(offer, room, "dummy-other-peer", alice.did)).toBeUndefined();
    expect(await verifyFriendKeyOffer(offer, room, from, bob.did)).toBeUndefined();
    const other = await signFriendKeyOffer(alice, bobKeys, room, from);
    expect(await verifyFriendKeyOffer({ ...offer, publicKey: other.publicKey }, room, from, alice.did)).toBeUndefined();
    const ordinaryProof = await signFriendProof(alice, room, from);
    expect(await verifyFriendKeyOffer({ ...offer, proof: ordinaryProof }, room, from, alice.did)).toBeUndefined();
    expect(await verifyFriendKeyOffer({ ...offer, publicKey: "dummy" }, room, from, alice.did)).toBeUndefined();
    expect(await verifyFriendKeyOffer(null, room, from, alice.did)).toBeUndefined();
  });

  it("双方のECDHとHKDFで同じ承認鍵を生成し、別ルームと別一時鍵を拒否する", async () => {
    const aliceOffer = await signFriendKeyOffer(alice, aliceKeys, room, from);
    const bobOffer = await signFriendKeyOffer(bob, bobKeys, room, "dummy-bob-peer");
    const alicePublic = await verifyFriendKeyOffer(aliceOffer, room, from, alice.did);
    const bobPublic = await verifyFriendKeyOffer(bobOffer, room, "dummy-bob-peer", bob.did);
    const senderKey = await deriveFriendApprovalKey(aliceKeys.privateKey, bobPublic!, room);
    const receiverKey = await deriveFriendApprovalKey(bobKeys.privateKey, alicePublic!, room);
    expect(senderKey.extractable).toBe(false);
    const pairKey = randomSecret();
    const payload = JSON.stringify({ pairKey });
    const sealed = await sealFriendPayload(senderKey, room, from, payload);
    expect(JSON.stringify(sealed)).not.toContain(pairKey);
    expect(await openFriendPayload(receiverKey, room, from, sealed)).toBe(payload);
    const wrongRoom = await deriveFriendApprovalKey(bobKeys.privateKey, alicePublic!, "dummy-other-room");
    expect(await openFriendPayload(wrongRoom, room, from, sealed)).toBeUndefined();
    const wrongKeys = await createFriendExchangeKey();
    const wrongKey = await deriveFriendApprovalKey(wrongKeys.privateKey, alicePublic!, room);
    expect(await openFriendPayload(wrongKey, room, from, sealed)).toBeUndefined();
  });

  it("曲線・鍵アルゴリズム・AAD境界を検査する", async () => {
    const wrongCurve = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-384" }, false, ["deriveBits"]);
    await expect(signFriendKeyOffer(alice, wrongCurve, room, from)).rejects.toThrow();
    await expect(deriveFriendApprovalKey(wrongCurve.privateKey, bobKeys.publicKey, room)).rejects.toThrow();
    const wrongAlgorithm = await crypto.subtle.generateKey({ name: "AES-CBC", length: 256 }, false, ["encrypt", "decrypt"]);
    await expect(sealFriendPayload(wrongAlgorithm, room, from, "dummy")).rejects.toThrow();
    await expect(signFriendKeyOffer(alice, aliceKeys, "dummy\nroom", from)).rejects.toThrow();
    await expect(importFriendPairKey("dummy")).rejects.toThrow();
  });
});

describe("フレンド暗号化メッセージ", () => {
  it("ペア鍵で暗号化し、改ざん・別送信元・別ルーム・別鍵を拒否する", async () => {
    const key = await importFriendPairKey(randomSecret());
    const payload = JSON.stringify({ t: "lib", v: 1, rev: 1, tracks: [] });
    const sealed = await sealFriendPayload(key, room, from, payload);
    expect(await openFriendPayload(key, room, from, sealed)).toBe(payload);
    expect(await openFriendPayload(key, "dummy-other-room", from, sealed)).toBeUndefined();
    expect(await openFriendPayload(key, room, "dummy-other-peer", sealed)).toBeUndefined();
    expect(await openFriendPayload(await importFriendPairKey(randomSecret()), room, from, sealed)).toBeUndefined();
    const box = (sealed.box[0] === "A" ? "B" : "A") + sealed.box.slice(1);
    expect(await openFriendPayload(key, room, from, { ...sealed, box })).toBeUndefined();
    expect(await openFriendPayload(key, room, from, { ...sealed, iv: "dummy" })).toBeUndefined();
    expect(await openFriendPayload(key, room, from, {} as FriendSealed)).toBeUndefined();
    expect((await sealFriendPayload(key, room, from, payload)).iv).not.toBe(sealed.iv);
  });

  it("暗号文の外側も型・サイズを検証し、最大ライブラリを64KiB以内で運ぶ", async () => {
    const key = await importFriendPairKey(randomSecret());
    const sealed = await sealFriendPayload(key, room, from, "x".repeat(MAX_FRIEND_PLAINTEXT_BYTES));
    const envelope = { t: "friend-sealed", v: 1, ...sealed };
    expect(new TextEncoder().encode(JSON.stringify(envelope)).length).toBeLessThanOrEqual(MAX_FRIEND_MESSAGE_BYTES);
    expect(decodeFriendMessage(envelope)).toEqual(envelope);
    expect(await openFriendPayload(key, room, from, sealed)).toHaveLength(MAX_FRIEND_PLAINTEXT_BYTES);
    await expect(sealFriendPayload(key, room, from, "x".repeat(MAX_FRIEND_PLAINTEXT_BYTES + 1))).rejects.toThrow();
    const keyOffer = await signFriendKeyOffer(alice, aliceKeys, room, from);
    const small = await sealFriendPayload(key, room, from, "dummy");
    const approval = { t: "friend-approved", v: 1, keyOffer, ...small };
    expect(decodeFriendMessage(approval)).toEqual(approval);
    const proof = await signFriendProof(alice, room, from);
    const req = { t: "friend-req", v: 1, name: "ダミー", proof, mac: randomSecret(), keyOffer };
    expect(decodeFriendMessage(req)).toEqual(req);
    for (const invalid of [{ ...approval, keyOffer: {} }, { ...req, keyOffer: {} },
      { ...envelope, box: "dummy" }, { ...envelope, iv: "dummy" },
      { ...approval, keyOffer: { ...keyOffer, publicKey: "dummy" } }]) {
      expect(decodeFriendMessage(invalid)).toBeUndefined();
    }
  });
});
