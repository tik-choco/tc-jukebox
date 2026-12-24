import { beforeAll, describe, expect, it } from "vitest";
import {
  createFriendExchangeKey, deriveFriendApprovalKey, importFriendPairKey, MAX_FRIEND_PLAINTEXT_BYTES,
  exportFriendExchangeKey, importFriendExchangeKey, openFriendPayload, sealFriendPayload,
} from "../src/offscreen/friend-crypto";
import type { FriendSealed } from "../src/offscreen/friend-crypto";
import { decodeFriendMessage, MAX_FRIEND_MESSAGE_BYTES, randomSecret } from "../src/offscreen/friend-protocol";

let aliceKeys: CryptoKeyPair;
let bobKeys: CryptoKeyPair;
const room = "dummy-invite-room";
const from = "dummy-alice-peer";
beforeAll(async () => {
  [aliceKeys, bobKeys] = await Promise.all([createFriendExchangeKey(), createFriendExchangeKey()]);
});

describe("フレンド鍵交換", () => {
  it("一時公開鍵を往復し、秘密鍵の書き出しと不正な公開鍵を拒否する", async () => {
    const publicKey = await exportFriendExchangeKey(aliceKeys.publicKey);
    expect((await importFriendExchangeKey(publicKey))?.algorithm).toEqual({ name: "ECDH", namedCurve: "P-256" });
    expect(aliceKeys.privateKey.extractable).toBe(false);
    await expect(exportFriendExchangeKey(aliceKeys.privateKey)).rejects.toThrow();
    // 長さと先頭バイトが正しくても、曲線上にない点は拒否する。
    for (const invalid of ["dummy", "", "BA" + "A".repeat(85), publicKey + "A"]) {
      expect(await importFriendExchangeKey(invalid)).toBeUndefined();
    }
  });

  it("双方のECDHとHKDFで同じ承認鍵を生成し、別ルームと別一時鍵を拒否する", async () => {
    const alicePublic = await importFriendExchangeKey(await exportFriendExchangeKey(aliceKeys.publicKey));
    const bobPublic = await importFriendExchangeKey(await exportFriendExchangeKey(bobKeys.publicKey));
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
    await expect(exportFriendExchangeKey(wrongCurve.publicKey)).rejects.toThrow();
    await expect(deriveFriendApprovalKey(wrongCurve.privateKey, bobKeys.publicKey, room)).rejects.toThrow();
    const wrongAlgorithm = await crypto.subtle.generateKey({ name: "AES-CBC", length: 256 }, false, ["encrypt", "decrypt"]);
    await expect(sealFriendPayload(wrongAlgorithm, room, from, "dummy")).rejects.toThrow();
    await expect(sealFriendPayload(await importFriendPairKey(randomSecret()), "dummy\nroom", from, "dummy")).rejects.toThrow();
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
    const publicKey = await exportFriendExchangeKey(aliceKeys.publicKey);
    const small = await sealFriendPayload(key, room, from, "dummy");
    const approval = { t: "friend-approved", v: 1, publicKey, ...small };
    expect(decodeFriendMessage(approval)).toEqual(approval);
    const req = { t: "friend-req", v: 1, name: "ダミー", mac: randomSecret(), publicKey };
    expect(decodeFriendMessage(req)).toEqual(req);
    for (const invalid of [{ ...approval, publicKey: undefined }, { ...req, publicKey: undefined },
      { ...envelope, box: "dummy" }, { ...envelope, iv: "dummy" },
      { ...approval, publicKey: "dummy" }]) {
      expect(decodeFriendMessage(invalid)).toBeUndefined();
    }
  });
});
