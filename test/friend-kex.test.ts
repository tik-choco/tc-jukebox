import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { base64url, fromBase64url } from "@tik-choco/mistvault";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFriendExchange, decapsulateFriendKey, encapsulateFriendKey, FRIEND_KEX_SUITE, importFriendExchangeKey,
  openFriendPayload, sealFriendPayload,
} from "../src/offscreen/friend-crypto";
import { FriendNetwork } from "../src/offscreen/friend-network";
import { decodeFriendMessage, randomSecret } from "../src/offscreen/friend-protocol";
import type { SavedState } from "../src/offscreen/friend-store";
import { decodeFriendMessage as decodeOld } from "./fixtures/friend-p256/friend-protocol";
import { FriendNetwork as OldFriendNetwork } from "./fixtures/friend-p256/friend-network";
import { connect, Endpoint, idle, invite, setup, stopNetworks } from "./friend-network-harness";
import type { FakeRooms, NetworkClass, TestNetwork } from "./friend-network-harness";
import { waitFor } from "./friend-test-clock";

const Old: NetworkClass<TestNetwork> = OldFriendNetwork;
const song = { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: ["rock"] }, liked: true, plays: 4 };
const parties = { room: "dummy-room", applicant: "did:key:dummy-applicant", inviter: "did:key:dummy-inviter" };
const saved = (endpoint: Endpoint): SavedState => JSON.parse(endpoint.values.get("tc-jukebox:friends:v1")!);
const friend = (endpoint: Endpoint, other: Endpoint) => saved(endpoint).friends.find(item => item.did === other.identity.did);
const online = (endpoint: Endpoint, other: Endpoint) => endpoint.state.friends.find(item => item.did === other.identity.did)?.online ?? false;
const approvals = (bus: FakeRooms) => bus.sent.filter(item => item.message.t === "friend-approved").map(item => item.message);
const requests = (bus: FakeRooms) => bus.sent.filter(item => item.message.t === "friend-req").map(item => item.message);
const request = (endpoint: Endpoint, link: string) => endpoint.active.command({ type: "request", link, name: "申請者" });

async function bothOnline(a: Endpoint, b: Endpoint): Promise<void> {
  await waitFor(() => { expect(online(a, b)).toBe(true); expect(online(b, a)).toBe(true); });
}

describe("併用方式の鍵導出", () => {
  it("P-256とML-KEM-768の両方の共有秘密と、方式・公開鍵・双方のDIDから鍵を作る", async () => {
    const own = await createFriendExchange();
    const sent = (await encapsulateFriendKey(own, parties))!;
    const ecdh = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "ECDH", public: (await importFriendExchangeKey(sent.publicKey))! }, own.ecdh.privateKey, 256));
    const kem = ml_kem768.decapsulate(fromBase64url(sent.kemCiphertext), own.kemSecret);
    const transcript = JSON.stringify([FRIEND_KEX_SUITE, parties.room, parties.applicant, parties.inviter,
      own.publicKey, own.kemPublic, sent.publicKey, sent.kemCiphertext]);
    // 文書に書いた手順をここで組み立て直し、同じ鍵になることを確かめる。
    const encode = (text: string) => new TextEncoder().encode(text);
    const digest = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(transcript))));
    const reference = async (...secrets: Uint8Array[]) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256",
      salt: encode(parties.room), info: encode(`${FRIEND_KEX_SUITE}\n${digest}`) },
    await crypto.subtle.importKey("raw", new Uint8Array(secrets.flatMap(secret => [...secret])), "HKDF", false, ["deriveKey"]),
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const sealed = await sealFriendPayload(sent.key, parties.room, "dummy-peer", "dummy");
    const open = (key: CryptoKey) => openFriendPayload(key, parties.room, "dummy-peer", sealed);
    expect(await open((await decapsulateFriendKey(own, sent, parties))!)).toBe("dummy");
    expect(await open(await reference(ecdh, kem))).toBe("dummy");
    // 片方の秘密だけを知っていても開けない。
    expect(await open(await reference(ecdh, new Uint8Array(32)))).toBeUndefined();
    expect(await open(await reference(new Uint8Array(32), kem))).toBeUndefined();
  });

  it("どちらかの秘密鍵、公開鍵、暗号文、DID、ルームが違うと開けない", async () => {
    const [own, other] = await Promise.all([createFriendExchange(), createFriendExchange()]);
    const sent = (await encapsulateFriendKey(own, parties))!;
    const otherSent = (await encapsulateFriendKey(own, parties))!;
    const sealed = await sealFriendPayload(sent.key, parties.room, "dummy-peer", "dummy");
    const cases: Parameters<typeof decapsulateFriendKey>[] = [
      [{ ...own, ecdh: other.ecdh }, sent, parties],
      [{ ...own, kemSecret: other.kemSecret }, sent, parties],
      [{ ...own, publicKey: other.publicKey }, sent, parties],
      [{ ...own, kemPublic: other.kemPublic }, sent, parties],
      [own, { ...sent, publicKey: otherSent.publicKey }, parties],
      [own, { ...sent, kemCiphertext: otherSent.kemCiphertext }, parties],
      [own, sent, { ...parties, applicant: "did:key:dummy-other" }],
      [own, sent, { ...parties, inviter: "did:key:dummy-other" }],
      [own, sent, { ...parties, room: "dummy-other-room" }],
    ];
    for (const args of cases) {
      const key = await decapsulateFriendKey(...args);
      expect(key).toBeDefined();
      expect(await openFriendPayload(key!, parties.room, "dummy-peer", sealed)).toBeUndefined();
    }
  });

  it("不正な公開鍵と暗号文を拒否する", async () => {
    const own = await createFriendExchange();
    const sent = (await encapsulateFriendKey(own, parties))!;
    // 係数が法の範囲を超える ML-KEM の公開鍵。
    const outOfRange = base64url(new Uint8Array(1184).fill(0xff));
    for (const kemPublic of ["", "dummy", outOfRange]) expect(await encapsulateFriendKey({ ...own, kemPublic }, parties)).toBeUndefined();
    expect(await encapsulateFriendKey({ ...own, publicKey: "dummy" }, parties)).toBeUndefined();
    expect(await decapsulateFriendKey(own, { ...sent, kemCiphertext: "dummy" }, parties)).toBeUndefined();
    expect(await decapsulateFriendKey(own, { ...sent, publicKey: "dummy" }, parties)).toBeUndefined();
  });

  it("知らない方式や壊れた提案をP-256だけの申請として扱わず、旧版は提案を無視する", async () => {
    const own = await createFriendExchange();
    const base = { t: "friend-req", v: 1, name: "申請者", mac: randomSecret(), publicKey: own.publicKey };
    const kex = { suite: FRIEND_KEX_SUITE, kemPublic: own.kemPublic };
    expect(decodeFriendMessage({ ...base, kex })).toEqual({ ...base, kex });
    expect(decodeFriendMessage(base)).toEqual(base);
    for (const invalid of [null, {}, "dummy", { ...kex, suite: "dummy" }, { ...kex, kemPublic: "dummy" }]) {
      expect(decodeFriendMessage({ ...base, kex: invalid })).toBeUndefined();
    }
    expect(decodeOld({ ...base, kex })).toEqual(base);

    const sent = (await encapsulateFriendKey(own, parties))!;
    const approval = { t: "friend-approved", v: 2, suite: FRIEND_KEX_SUITE, publicKey: sent.publicKey, kemCiphertext: sent.kemCiphertext,
      ...await sealFriendPayload(sent.key, parties.room, "dummy-peer", "dummy") };
    expect(decodeFriendMessage(approval)).toEqual(approval);
    for (const invalid of [{ suite: "dummy" }, { suite: undefined }, { kemCiphertext: "dummy" }, { publicKey: "dummy" }, { v: 3 }]) {
      expect(decodeFriendMessage({ ...approval, ...invalid })).toBeUndefined();
    }
    expect(decodeOld(approval)).toBeUndefined();
  });
});

describe("フレンド承認の鍵共有", { timeout: 20_000 }, () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { stopNetworks(); vi.useRealTimers(); });

  it("新版同士は併用方式でつながり、申請は旧版の上限にも収まる", async () => {
    const { bus, endpoints: [a, b] } = await setup();
    const created = await invite(a);
    expect(await b.active.command({ type: "request", link: created.link, name: "\u{1F3B5}".repeat(40) })).toEqual({ ok: true });
    await waitFor(() => expect(a.state.pending).toHaveLength(1));
    await a.active.command({ type: "approve", id: a.state.pending[0].id });
    await bothOnline(a, b);
    expect(requests(bus)[0].kex).toEqual({ suite: FRIEND_KEX_SUITE, kemPublic: expect.any(String) });
    expect(approvals(bus).length).toBeGreaterThan(0);
    for (const message of approvals(bus)) expect(message).toMatchObject({ v: 2, suite: FRIEND_KEX_SUITE });
    expect(friend(a, b)).toMatchObject({ kex: FRIEND_KEX_SUITE });
    expect(friend(b, a)).toMatchObject({ kex: FRIEND_KEX_SUITE, pairKey: friend(a, b)!.pairKey });
    const bytes = bus.sent.filter(item => item.message.t === "friend-req").map(item => new TextEncoder().encode(item.payload).length);
    expect(Math.max(...bytes)).toBeLessThanOrEqual(4096);
  });

  for (const [title, oldIndex] of [["旧版の招待に新版が申請する", 0], ["新版の招待に旧版が申請する", 1]] as const) {
    it(`${title}と、P-256だけでつながり曲も届く`, async () => {
      const { bus, endpoints } = await setup();
      const [a, b] = endpoints;
      await endpoints[oldIndex].replace(Old);
      a.active.publish(1, [song]);
      await connect(a, b, (await invite(a)).link);
      await waitFor(() => expect(b.state.libraries[a.identity.did]?.rev).toBe(1));
      for (const message of approvals(bus)) expect(message.v).toBe(1);
      const own = endpoints[1 - oldIndex], other = endpoints[oldIndex];
      expect(friend(own, other)!.kex).toBeUndefined();
      expect(friend(own, other)!.pairKey).toBe(friend(other, own)!.pairKey);
    });
  }

  it("併用確立後は、相手のDIDの正しい署名があってもP-256だけの承認を拒否する", async () => {
    const { bus, endpoints: [a, b] } = await setup();
    const created = await invite(a);
    await connect(a, b, created.link);
    const before = friend(b, a)!;
    await a.replace(Old);
    await b.replace(FriendNetwork);
    await bothOnline(a, b);
    bus.sent.length = 0;
    await request(b, created.link);
    await waitFor(() => expect(approvals(bus)).toEqual([expect.objectContaining({ v: 1 })]));
    await idle(a, b);
    expect(b.state.outgoing).toEqual([expect.objectContaining({ status: "pending" })]);
    expect(friend(b, a)).toEqual(before);
    // 相手が新版に戻れば、同じ申請が完了する。
    await a.replace(FriendNetwork);
    vi.setSystemTime(Date.now() + 61_000);
    await vi.advanceTimersByTimeAsync(61_000);
    await waitFor(() => expect(b.state.outgoing).toHaveLength(0));
    expect(friend(b, a)).toEqual(before);
    await bothOnline(a, b);
  });

  it("併用確立後は、相手のDIDの正しい署名があってもP-256だけの申請を拒否する", async () => {
    const { bus, endpoints: [a, b] } = await setup();
    const created = await invite(a);
    await connect(a, b, created.link);
    const before = friend(a, b)!;
    await a.replace(FriendNetwork);
    await b.replace(Old);
    bus.sent.length = 0;
    await request(b, created.link);
    await waitFor(() => expect(requests(bus)).toHaveLength(1));
    expect(requests(bus)[0].kex).toBeUndefined();
    await idle(a, b);
    expect(approvals(bus)).toHaveLength(0);
    expect(friend(a, b)).toEqual(before);
    // 利用者がフレンドを解除すれば、旧版の相手ともやり直せる。
    await a.active.command({ type: "remove", did: b.identity.did });
    await idle(a, b);
    vi.setSystemTime(Date.now() + 11_000);
    await connect(a, b, created.link);
    expect(friend(a, b)!.kex).toBeUndefined();
  });

  it("承認待ちの間も、併用方式で応答した相手をP-256だけへ戻さない", async () => {
    const { bus, endpoints: [a, b] } = await setup();
    const created = await invite(a);
    await request(b, created.link);
    await waitFor(() => expect(saved(b).outgoing[0].kex).toBe(FRIEND_KEX_SUITE));
    // 招待側が旧版に戻って承認しても、申請側は受け取らない。
    await a.replace(Old);
    await b.replace(FriendNetwork);
    await waitFor(() => expect(a.state.pending).toHaveLength(1));
    await a.active.command({ type: "approve", id: a.state.pending[0].id });
    await waitFor(() => expect(approvals(bus).at(-1)?.v).toBe(1));
    await idle(a, b);
    expect(b.state.friends).toHaveLength(0);

    // 申請側が旧版に戻っても、招待側は承認待ちをP-256だけに書き換えない。
    const other = await setup();
    const [c, d] = other.endpoints;
    const second = await invite(c);
    await request(d, second.link);
    await waitFor(() => expect(c.state.pending).toHaveLength(1));
    await idle(c, d);
    await d.replace(Old);
    vi.setSystemTime(Date.now() + 11_000);
    other.bus.sent.length = 0;
    await request(d, second.link);
    await waitFor(() => expect(requests(other.bus).length).toBeGreaterThan(0));
    await idle(c, d);
    expect(approvals(other.bus)).toHaveLength(0);
  });

  const flip = (value: unknown) => { const text = String(value); return (text[0] === "A" ? "B" : "A") + text.slice(1); };
  const changes: [string, string, (message: Record<string, any>) => void][] = [
    ["申請から併用方式の提案を外す", "friend-req", message => { delete message.kex; }],
    ["申請の方式を変える", "friend-req", message => { message.kex.suite = "dummy"; }],
    ["申請のML-KEM公開鍵を変える", "friend-req", message => { message.kex.kemPublic = base64url(ml_kem768.keygen().publicKey as Uint8Array<ArrayBuffer>); }],
    ["承認の方式を変える", "friend-approved", message => { message.suite = "dummy"; }],
    ["承認の版をP-256だけの版に変える", "friend-approved", message => { message.v = 1; }],
    ["承認のML-KEM暗号文を変える", "friend-approved", message => { message.kemCiphertext = flip(message.kemCiphertext); }],
    ["承認の本文を変える", "friend-approved", message => { message.box = flip(message.box); }],
  ];
  for (const [title, type, change] of changes) {
    it(`中継者が${title}と拒否し、P-256だけでは成立させない`, async () => {
      const { bus, endpoints: [a, b] } = await setup();
      const created = await invite(a);
      if (type === "friend-approved") {
        await request(b, created.link);
        await waitFor(() => expect(a.state.pending).toHaveLength(1));
        await idle(a, b);
      }
      let changed = 0;
      bus.relay = (payload, message) => {
        if (message.t !== type) return payload;
        changed++;
        const copy = structuredClone(message);
        change(copy);
        return `${payload.slice(0, payload.indexOf("\n"))}\n${JSON.stringify(copy)}`;
      };
      if (type === "friend-req") await request(b, created.link);
      else await a.active.command({ type: "approve", id: a.state.pending[0].id });
      await waitFor(() => expect(changed).toBeGreaterThan(0));
      await idle(a, b);
      expect(b.state.friends).toHaveLength(0);
      if (type === "friend-req") expect(a.state.pending).toHaveLength(0);
      // 改ざんが止まれば、再送で併用方式が成立する。
      bus.relay = undefined;
      vi.setSystemTime(Date.now() + 61_000);
      await request(b, created.link);
      if (type === "friend-req") {
        await waitFor(() => expect(a.state.pending).toHaveLength(1));
        await a.active.command({ type: "approve", id: a.state.pending[0].id });
      }
      await bothOnline(a, b);
      expect(friend(b, a)).toMatchObject({ kex: FRIEND_KEX_SUITE, pairKey: friend(a, b)!.pairKey });
    });
  }

  /** Two friends whose pair key was exchanged by the old version, now running the new one. */
  async function upgradedFriends() {
    const context = await setup();
    const [a, b] = context.endpoints;
    await a.replace(Old);
    await b.replace(Old);
    await connect(a, b, (await invite(a)).link);
    const before = friend(a, b)!;
    await a.replace(FriendNetwork);
    await b.replace(FriendNetwork);
    return { ...context, a, b, before };
  }

  it("既存フレンドは更新後もそのままつながり、再招待でペア鍵を併用方式の新しい鍵に替える", async () => {
    const { a, b, before } = await upgradedFriends();
    await bothOnline(a, b);
    expect(friend(a, b)).toEqual(before);
    expect(friend(b, a)!.pairKey).toBe(before.pairKey);

    await request(b, (await invite(a)).link);
    await waitFor(() => expect(friend(a, b)?.kex).toBe(FRIEND_KEX_SUITE));
    await bothOnline(a, b);
    const after = friend(a, b)!;
    expect(after).toEqual({ ...before, pairKey: after.pairKey, kex: FRIEND_KEX_SUITE });
    expect(after.pairKey).not.toBe(before.pairKey);
    expect(friend(b, a)).toMatchObject({ pairKey: after.pairKey, kex: FRIEND_KEX_SUITE });
    expect(a.state.friends).toHaveLength(1);
    expect(b.state.friends).toHaveLength(1);
  });

  it("片方だけを更新した既存フレンドもつながり、旧版の相手には同じ鍵を返す", async () => {
    const { a, b, before } = await upgradedFriends();
    await b.replace(Old);
    await bothOnline(a, b);
    await request(b, (await invite(a)).link);
    await waitFor(() => expect(b.state.outgoing).toHaveLength(0));
    expect(friend(a, b)).toEqual(before);
    expect(friend(b, a)!.pairKey).toBe(before.pairKey);
    await bothOnline(a, b);
  });

  it("新しい鍵が相手に届くまでは元の鍵でつながり、再起動と再送の後に入れ替わる", async () => {
    const { bus, a, b, before } = await upgradedFriends();
    await bothOnline(a, b);
    bus.relay = (payload, message) => message.t === "friend-approved" ? undefined : payload;
    await request(b, (await invite(a)).link);
    await waitFor(() => expect(friend(a, b)?.nextPairKey).toBeDefined());
    const next = friend(a, b)!.nextPairKey;
    await idle(a, b);
    expect(friend(a, b)!.pairKey).toBe(before.pairKey);
    await bothOnline(a, b);
    await a.replace(FriendNetwork);
    await bothOnline(a, b);
    expect(friend(a, b)).toMatchObject({ pairKey: before.pairKey, nextPairKey: next });

    bus.relay = undefined;
    await vi.advanceTimersByTimeAsync(61_000);
    await waitFor(() => expect(friend(a, b)?.nextPairKey).toBeUndefined());
    expect(friend(a, b)).toMatchObject({ pairKey: next, kex: FRIEND_KEX_SUITE });
    expect(friend(b, a)).toMatchObject({ pairKey: next, kex: FRIEND_KEX_SUITE });
    await bothOnline(a, b);
  });

  it("既存フレンドが互いに再招待しても、1つの新しい鍵にそろう", async () => {
    const { bus, a, b, before } = await upgradedFriends();
    await bothOnline(a, b);
    const [first, second] = [await invite(a), await invite(b)];
    bus.holdApprovals = true;
    await request(b, first.link);
    await request(a, second.link);
    await waitFor(() => expect(bus.held).toHaveLength(2));
    const keys = [friend(a, b)!.nextPairKey!, friend(b, a)!.nextPairKey!];
    expect(new Set([...keys, before.pairKey]).size).toBe(3);
    bus.holdApprovals = false;
    bus.held.splice(0).forEach(deliver => deliver());
    await waitFor(() => {
      for (const item of [friend(a, b), friend(b, a)]) {
        expect(item).toMatchObject({ pairKey: [...keys].sort()[0], kex: FRIEND_KEX_SUITE });
        expect(item!.nextPairKey).toBeUndefined();
      }
    });
    await bothOnline(a, b);
  });
});
