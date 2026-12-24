import { beforeAll, describe, expect, it } from "vitest";
import { verifyStringWithDid } from "@tik-choco/mistseed/identity";
import { createDidSigner } from "./did-signer";
import type { DidSigner } from "@tik-choco/mistseed/identity";
import {
  createInvite, decodeFriendMessage, deriveInviteRoom, derivePairRoom, encodeInvite,
  fitFriendTracks, INVITE_LIFETIME_MS, MAX_FRIEND_MESSAGE_BYTES, MAX_FRIEND_TEXT_BYTES, MAX_FRIEND_TRACKS,
  parseInvite, randomSecret, parseFriendFrame, requestMac, signFriendFrame,
  verifyFriendFrame, verifyRequestMac,
} from "../src/offscreen/friend-protocol";
import type { FriendMessage } from "../src/offscreen/friend-protocol";
import type { FriendTrack } from "../src/shared/friends";
import { createFriendExchangeKey, exportFriendExchangeKey, MAX_FRIEND_PLAINTEXT_BYTES } from "../src/offscreen/friend-crypto";
import { FrameNonces, signFrame } from "../src/core/signed-frame";

let alice: DidSigner;
let bob: DidSigner;
beforeAll(async () => { [alice, bob] = await Promise.all([createDidSigner(), createDidSigner()]); });

function track(index = 0): FriendTrack {
  const youtubeId = index.toString().padStart(11, "0");
  return { track: { id: `yt:${youtubeId}`, youtubeId, title: "曲", artist: "", tags: [] }, liked: true, plays: 2 };
}

describe("フレンド招待リンク", () => {
  it("指定形式の署名付きリンクを生成して Unicode 名と7日間の有効期限を復元する", async () => {
    const now = Date.now();
    const invite = await createInvite(alice, "招待する人", now);
    expect(invite.exp).toBe(now + INVITE_LIFETIME_MS);
    expect(invite.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const link = encodeInvite(invite);
    expect(link).toMatch(/^tcjb:\/\/friend\/v1\/[A-Za-z0-9_-]+$/);
    expect(await parseInvite(link, now)).toEqual(invite);
    expect(Object.keys(invite).sort()).toEqual(["did", "exp", "name", "secret", "sig", "v"]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(invite.secret)));
    const secretHash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    expect(await verifyStringWithDid(alice.did, `tc-jukebox/invite/v1\n${alice.did}\n${invite.name}\n${invite.exp}\n${secretHash}`, invite.sig)).toBe(true);
    expect((await parseInvite(encodeInvite(await createInvite(alice, "😀".repeat(40), now)), now))?.name).toBe("😀".repeat(40));
  });

  it("期限切れ・不正形式・型やキーの改ざんを拒否する", async () => {
    const now = Date.now();
    const invite = await createInvite(alice, "ダミー", now);
    const link = encodeInvite(invite);
    expect(await parseInvite(link, invite.exp)).toBeUndefined();
    expect(await parseInvite(link + "=", now)).toBeUndefined();
    expect(await parseInvite(link + "/extra", now)).toBeUndefined();
    expect(await parseInvite(link.replace("/v1/", "/v2/"), now)).toBeUndefined();
    expect(await parseInvite("https://example.invalid/", now)).toBeUndefined();
    expect(await parseInvite(undefined, now)).toBeUndefined();
    const wrap = (value: unknown) => "tcjb://friend/v1/" + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    for (const value of [null, [], { ...invite, did: "dummy" }, { ...invite, secret: "dummy" },
      { ...invite, exp: now + INVITE_LIFETIME_MS + 1 }, { ...invite, exp: "tomorrow" },
      { ...invite, v: 2 }, { ...invite, name: "x".repeat(41) }, { ...invite, name: " " }, { ...invite, extra: true }]) {
      expect(await parseInvite(wrap(value), now)).toBeUndefined();
    }
  });

  it("有効なDID・名前・期限・secretへの書き換えと署名なしの旧形式を拒否する", async () => {
    const now = Date.now();
    const invite = await createInvite(alice, "ダミー招待者", now);
    for (const changed of [{ ...invite, did: bob.did }, { ...invite, name: "別のダミー招待者" },
      { ...invite, exp: invite.exp - 1000 }, { ...invite, secret: randomSecret() },
      { ...invite, sig: (await createInvite(bob, invite.name, now)).sig }]) {
      expect(await parseInvite(encodeInvite(changed), now)).toBeUndefined();
    }
    const legacy = { v: invite.v, did: invite.did, name: invite.name, secret: invite.secret, exp: invite.exp };
    const oldLink = "tcjb://friend/v1/" + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(legacy))))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(await parseInvite(oldLink, now)).toBeUndefined();
  });

  it("各招待の secret は独立し、ルーム導出は双方で一致する", async () => {
    const first = await createInvite(alice, "ダミー");
    const second = await createInvite(alice, "ダミー");
    expect(first.secret).not.toBe(second.secret);
    const parsed = (await parseInvite(encodeInvite(first)))!;
    expect(await deriveInviteRoom(first.secret)).toBe(await deriveInviteRoom(parsed.secret));
    expect(await deriveInviteRoom(first.secret)).toMatch(/^tcjb-inv-[a-f0-9]{32}$/);
    expect(await deriveInviteRoom(first.secret)).not.toBe(await deriveInviteRoom(second.secret));
    const pairKey = randomSecret();
    expect(await derivePairRoom(alice.did, bob.did, pairKey)).toBe(await derivePairRoom(bob.did, alice.did, pairKey));
    expect(await derivePairRoom(alice.did, bob.did, pairKey)).toMatch(/^tcjb-f-[a-f0-9]{32}$/);
    expect(() => derivePairRoom(alice.did, alice.did, pairKey)).toThrow();
    expect(() => deriveInviteRoom("dummy")).toThrow();
  });
});

describe("署名付きメッセージと招待 HMAC", () => {
  it("実ルーム・transport送信元・context・MAC・自己DIDを検証する", async () => {
    const secret = randomSecret();
    const room = await deriveInviteRoom(secret);
    const from = "dummy-applicant-peer";
    const mac = await requestMac(secret, bob.did, room);
    const text = JSON.stringify({ t: "friend-req", v: 1, name: "ダミー申請者", mac });
    const payload = await signFriendFrame(bob, { room, from, to: "" }, text);
    const verify = (framed: string, change = {}, key = secret, tag = mac) => verifyFriendFrame(parseFriendFrame(framed)!,
      { room, from, selfPeerId: "dummy-owner-peer", selfDid: alice.did, nonces: new FrameNonces(), now: Date.now(), ...change },
      did => verifyRequestMac(key, did, room, tag));
    const rejected = { reason: "authentication" };
    expect(await verify(payload)).toEqual({ did: bob.did });
    expect(await verify(payload, { room: room + "x" })).toEqual(rejected);
    expect(await verify(payload, { from: "dummy-other-peer" })).toEqual(rejected);
    expect(await verify(payload, {}, randomSecret())).toEqual(rejected);
    expect(await verify(payload, {}, secret, randomSecret())).toEqual(rejected);
    expect(await verify(payload, { selfDid: bob.did })).toEqual(rejected);
    expect(await verifyRequestMac(secret, alice.did, room, mac)).toBe(false);
    expect(await verifyRequestMac(secret, bob.did, room, "dummy")).toBe(false);
    const otherType = await signFrame(bob, { type: "tc-jukebox:listen", room, from, to: "" }, text);
    expect(await verify(otherType)).toEqual(rejected);
    expect(await verify(payload.replaceAll(bob.did, alice.did))).toEqual(rejected);
  });

  it("同じ招待のMACを別DIDに流用できない", async () => {
    const secret = randomSecret();
    const room = await deriveInviteRoom(secret);
    const aliceMac = await requestMac(secret, alice.did, room);
    const bobMac = await requestMac(secret, bob.did, room);
    expect(await verifyRequestMac(secret, alice.did, room, aliceMac)).toBe(true);
    expect(await verifyRequestMac(secret, bob.did, room, bobMac)).toBe(true);
    expect(await verifyRequestMac(secret, bob.did, room, aliceMac)).toBe(false);
  });
});

describe("フレンド専用ワイヤ境界", () => {
  it("receives track data without accepting remote taste vectors or positions", () => {
    const decoded = decodeFriendMessage({ t: "lib", v: 1, rev: 2, tracks: [track()],
      profile: { vector: [1], position: [1, 1, 1] }, vector: [1], position: [1, 1, 1] });
    expect(decoded).toEqual({ t: "lib", v: 1, rev: 2, tracks: [track()] });
    expect(decoded).not.toHaveProperty("profile");
    expect(decoded).not.toHaveProperty("vector");
    expect(decoded).not.toHaveProperty("position");
  });

  it("各メッセージの型を復元し、不完全な申請・承認を拒否する", async () => {
    const publicKey = await exportFriendExchangeKey((await createFriendExchangeKey()).publicKey);
    const messages: FriendMessage[] = [
      { t: "friend-req", v: 1, name: "ダミー", mac: randomSecret(), publicKey },
      { t: "friend-req-ack", v: 1, state: "pending" },
      { t: "friend-ok", v: 1, name: "ダミー", pairKey: randomSecret() },
      { t: "friend-no", v: 1 }, { t: "friend-hello", v: 1, rev: 2 },
      { t: "friend-hello", v: 1 }, { t: "lib-req", v: 1 }, { t: "lib", v: 1, rev: 2, tracks: [track()] },
      { t: "rev", v: 1, rev: 2 }, { t: "friend-bye", v: 1 },
    ];
    for (const message of messages) {
      const decoded = decodeFriendMessage(JSON.stringify(message));
      expect(decoded).toEqual(message);
      expect(decodeFriendMessage(new TextEncoder().encode(JSON.stringify(message)))).toEqual(decoded);
      expect(decodeFriendMessage(new TextEncoder().encode(JSON.stringify(message)).buffer)).toEqual(decoded);
    }
    const mac = randomSecret();
    for (const value of [{ t: "friend-ok", v: 1, name: "ダミー" }, { t: "friend-req-ack", v: 1 },
      { t: "friend-req-ack", v: 1, state: "approved" }, { t: "friend-hello", v: 1, rev: -1 },
      { t: "friend-req", v: 1, name: "ダミー", mac: "dummy", publicKey }, { t: "friend-req", v: 1, name: "ダミー", mac },
      { t: "friend-req", v: 1, name: "ダミー", mac, publicKey: "dummy" }]) {
      expect(decodeFriendMessage(value)).toBeUndefined();
    }
  });

  it("GLOBAL型・サイズ超過・不正曲・不正カウンタを拒否する", () => {
    for (const value of [null, "{", [], { t: "hello", v: 1 }, { t: "lib-req", v: 2 },
      { t: "lib", v: 1, rev: NaN, tracks: [] }, { t: "lib", v: 1, rev: 1, tracks: [null] },
      { t: "lib", v: 1, rev: 1, tracks: [{ ...track(), liked: "yes" }] },
      { t: "lib", v: 1, rev: 1, tracks: [{ ...track(), plays: -1 }] },
      { t: "lib", v: 1, rev: 1, tracks: [{ ...track(), track: { title: "ダミー" } }] },
      { t: "lib", v: 1, rev: 1, tracks: Array.from({ length: MAX_FRIEND_TRACKS + 1 }, () => track()) },
      { t: "lib-req", v: 1, extra: "界".repeat(MAX_FRIEND_MESSAGE_BYTES / 2) },
      new Uint8Array(MAX_FRIEND_MESSAGE_BYTES + 1)]) {
      expect(decodeFriendMessage(value)).toBeUndefined();
    }
    const cycle: { self?: unknown } = {}; cycle.self = cycle;
    expect(decodeFriendMessage(cycle)).toBeUndefined();
  });

  it("最大500曲とUTF8バイト上限に収め、既存sanitizeTrackで安全な曲だけを送る", async () => {
    const items = Array.from({ length: 700 }, (_, index) => track(index));
    const tracks = fitFriendTracks(1, items);
    const payload = JSON.stringify({ t: "lib", v: 1, rev: 1, tracks });
    expect(tracks.length).toBeLessThanOrEqual(500);
    expect(tracks.length).toBeGreaterThan(0);
    expect(new TextEncoder().encode(payload).byteLength).toBeLessThanOrEqual(MAX_FRIEND_MESSAGE_BYTES);
    expect(new TextEncoder().encode(payload).byteLength).toBeLessThanOrEqual(MAX_FRIEND_TEXT_BYTES);
    // 署名を付けても暗号化できる大きさに収まる。
    const framed = await signFriendFrame(alice, { room: "r".repeat(128), from: "f".repeat(128), to: "t".repeat(128) }, payload);
    expect(new TextEncoder().encode(framed).byteLength).toBeLessThanOrEqual(MAX_FRIEND_PLAINTEXT_BYTES);
    expect(parseFriendFrame(framed)?.text).toBe(payload);
    expect(decodeFriendMessage(payload)?.t).toBe("lib");
    const invalid = { ...track(), plays: -1 };
    expect(fitFriendTracks(1, [invalid, track()])).toHaveLength(1);
    const unsafe = { ...track(), track: { ...track().track, artwork: "https://example.invalid/tracker" } };
    expect(fitFriendTracks(1, [unsafe])[0].track.artwork).toBeUndefined();
  });
});
