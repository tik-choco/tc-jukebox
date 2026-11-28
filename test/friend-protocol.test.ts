import { beforeAll, describe, expect, it } from "vitest";
import { createDidIdentity, verifyStringWithDid } from "@tik-choco/mistseed/identity";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import { signPeerProof } from "@tik-choco/mistseed/peer";
import {
  createInvite, decodeFriendMessage, deriveInviteRoom, derivePairRoom, encodeInvite,
  fitFriendTracks, INVITE_LIFETIME_MS, MAX_FRIEND_MESSAGE_BYTES, MAX_FRIEND_TRACKS,
  parseInvite, randomSecret, requestMac, signFriendProof, verifyFriendProof,
  verifyFriendRequest, verifyRequestMac,
} from "../src/offscreen/friend-protocol";
import type { FriendMessage } from "../src/offscreen/friend-protocol";
import type { FriendTrack } from "../src/shared/friends";
import { MAX_FRIEND_PLAINTEXT_BYTES } from "../src/offscreen/friend-crypto";

let alice: DidIdentity;
let bob: DidIdentity;
beforeAll(async () => { [alice, bob] = await Promise.all([createDidIdentity(), createDidIdentity()]); });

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

describe("DID proof と招待 HMAC", () => {
  it("実ルーム・transport送信元・context・MAC・自己DIDを検証する", async () => {
    const secret = randomSecret();
    const room = await deriveInviteRoom(secret);
    const from = "dummy-applicant-peer";
    const proof = await signFriendProof(bob, room, from);
    const mac = await requestMac(secret, bob.did, room);
    const message: Extract<FriendMessage, { t: "friend-req" }> = { t: "friend-req", v: 1, name: "ダミー申請者", proof, mac };
    expect(await verifyFriendRequest(message, secret, room, from, alice.did)).toBe(bob.did);
    expect(await verifyFriendRequest(message, secret, room + "x", from, alice.did)).toBeUndefined();
    expect(await verifyFriendRequest(message, secret, room, "dummy-other-peer", alice.did)).toBeUndefined();
    expect(await verifyFriendRequest(message, randomSecret(), room, from, alice.did)).toBeUndefined();
    expect(await verifyFriendRequest({ ...message, mac: randomSecret() }, secret, room, from, alice.did)).toBeUndefined();
    expect(await verifyFriendRequest(message, secret, room, from, bob.did)).toBeUndefined();
    expect(await verifyRequestMac(secret, alice.did, room, mac)).toBe(false);
    expect(await verifyRequestMac(secret, bob.did, room, "dummy")).toBe(false);
    const otherContext = await signPeerProof(bob, { room, peerId: from, context: "dummy-context" });
    expect(await verifyFriendProof(otherContext, room, from)).toBeUndefined();
    expect(await verifyFriendProof({ ...proof, did: alice.did }, room, from)).toBeUndefined();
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

  it("申請の受領・承認・拒否に proof を要求し、各メッセージの型を復元する", async () => {
    const proof = await signFriendProof(alice, "dummy-room", "dummy-peer");
    const messages: FriendMessage[] = [
      { t: "friend-req", v: 1, name: "ダミー", proof, mac: randomSecret() },
      { t: "friend-req-ack", v: 1, state: "pending", proof },
      { t: "friend-ok", v: 1, name: "ダミー", proof, pairKey: randomSecret() },
      { t: "friend-no", v: 1, proof }, { t: "friend-hello", v: 1, proof, rev: 2 },
      { t: "friend-hello", v: 1, proof }, { t: "lib-req", v: 1 }, { t: "lib", v: 1, rev: 2, tracks: [track()] },
      { t: "rev", v: 1, rev: 2 }, { t: "friend-bye", v: 1 },
    ];
    for (const message of messages) {
      const decoded = decodeFriendMessage(JSON.stringify(message));
      expect(decoded).toEqual(message);
      expect(decodeFriendMessage(new TextEncoder().encode(JSON.stringify(message)))).toEqual(decoded);
      expect(decodeFriendMessage(new TextEncoder().encode(JSON.stringify(message)).buffer)).toEqual(decoded);
    }
    for (const value of [{ t: "friend-no", v: 1 }, { t: "friend-ok", v: 1, name: "ダミー", proof },
      { t: "friend-req-ack", v: 1, state: "pending" }, { t: "friend-req-ack", v: 1, state: "approved", proof },
      { t: "friend-hello", v: 1, proof, rev: -1 }, { t: "friend-req", v: 1, name: "ダミー", proof, mac: "dummy" },
      { t: "friend-hello", v: 1, proof: { ...proof, didSig: "dummy" } },
      { t: "friend-hello", v: 1, proof: { ...proof, delegation: {} } }]) {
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

  it("最大500曲とUTF8バイト上限に収め、既存sanitizeTrackで安全な曲だけを送る", () => {
    const items = Array.from({ length: 700 }, (_, index) => track(index));
    const tracks = fitFriendTracks(1, items);
    const payload = JSON.stringify({ t: "lib", v: 1, rev: 1, tracks });
    expect(tracks.length).toBeLessThanOrEqual(500);
    expect(tracks.length).toBeGreaterThan(0);
    expect(new TextEncoder().encode(payload).byteLength).toBeLessThanOrEqual(MAX_FRIEND_MESSAGE_BYTES);
    expect(new TextEncoder().encode(payload).byteLength).toBeLessThanOrEqual(MAX_FRIEND_PLAINTEXT_BYTES);
    expect(decodeFriendMessage(payload)?.t).toBe("lib");
    const invalid = { ...track(), plays: -1 };
    expect(fitFriendTracks(1, [invalid, track()])).toHaveLength(1);
    const unsafe = { ...track(), track: { ...track().track, artwork: "https://example.invalid/tracker" } };
    expect(fitFriendTracks(1, [unsafe])[0].track.artwork).toBeUndefined();
  });
});
