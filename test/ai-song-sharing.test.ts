import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSong, decryptSong, songHash } from "../src/offscreen/ai-song-cipher";
import { SongSharing, type SongSharingHooks } from "../src/offscreen/ai-song-sharing";
import { parseSongMessage, SONG_FRAGMENT_BYTES, SONG_MAX_BYTES, type SongOffer, type SongMessage } from "../src/offscreen/ai-song-wire";
import { decodeFriendMessage } from "../src/offscreen/friend-protocol";
import { friendShare } from "../src/background/friends";

const audio = new Uint8Array([73, 68, 51, 0, 0, 0, 0]);
const active: SongSharing[] = [];
afterEach(() => { active.splice(0).forEach(peer => peer.disconnect()); vi.useRealTimers(); });

async function fixture(cidWorks = true, size = audio.length) {
  const bytes = new Uint8Array(size); bytes.set(audio);
  const hash = await songHash(bytes);
  const id = `ai:${hash}`;
  const saved = vi.fn(async () => {}), revoked = vi.fn(async () => {});
  let visibility = "friends", consent = true, authenticated = true;
  let stored: Uint8Array | undefined;
  const sent: SongMessage[] = [];
  const queue: (() => Promise<void>)[] = [];
  const hooks: SongSharingHooks = {
    ids: async () => [id],
    enabled: async () => consent,
    get: async () => ({ id, title: "作った曲", mime: "audio/mpeg", bytes: bytes.length, partId: `f:${hash}`, visibility }),
    read: async () => bytes,
    receive: saved,
    revoke: revoked,
    store: async box => { stored = box; return "dummy-cid"; },
    retrieve: async () => cidWorks ? stored ?? null : null,
  };
  const sender = new SongSharing(hooks, async (_, msg) => { sent.push(msg); queue.push(() => receiver.receive("sender", msg)); }, () => authenticated, () => "友達");
  const receiver = new SongSharing({ ...hooks, get: async () => undefined }, async (_, msg) => { sent.push(msg); queue.push(() => sender.receive("receiver", msg)); }, () => authenticated, () => "友達");
  active.push(sender, receiver);
  const flush = async () => { for (let i = 0; queue.length && i < 100; i++) await queue.shift()!(); };
  return { bytes, id, sender, receiver, sent, saved, revoked, flush,
    private: () => { visibility = "private"; }, noConsent: () => { consent = false; }, unauthenticated: () => { authenticated = false; } };
}

describe("friend AI songs", () => {
  it("encrypts per song, retrieves a CID, verifies bytes and saves with sender identity", async () => {
    const f = await fixture(); await f.sender.share(f.id, ["receiver"]); await f.flush();
    expect(f.saved).toHaveBeenCalledWith("sender", "友達", expect.objectContaining({ id: f.id }), f.bytes, expect.any(Function), false);
    expect(f.sent.some(msg => msg.t === "ai-song-fetch")).toBe(false);
    const a = await encryptSong(audio), b = await encryptSong(audio);
    expect(a.key).not.toBe(b.key);
    expect(a.box).not.toEqual(audio);
  });
  it("falls back to ordered fragments bounded by logical 48 KiB chunks", async () => {
    const f = await fixture(false, SONG_FRAGMENT_BYTES * 3); await f.sender.share(f.id, ["receiver"]); await f.flush();
    expect(f.saved).toHaveBeenCalledTimes(1);
    const chunks = f.sent.filter(msg => msg.t === "ai-song-chunk");
    expect(chunks.length).toBe(4);
    expect(chunks.every(msg => JSON.stringify(msg).length < 48 * 1024)).toBe(true);
  });
  it("excludes private songs and requires current consent and friend authentication", async () => {
    for (const disable of ["private", "noConsent", "unauthenticated"] as const) {
      const f = await fixture(); f[disable](); await f.sender.share(f.id, ["receiver"]); await f.flush();
      expect(f.sent).toEqual([]); expect(f.saved).not.toHaveBeenCalled();
    }
    const f = await fixture(); await f.sender.share(f.id, ["receiver"]); f.unauthenticated(); await f.flush();
    expect(f.saved).not.toHaveBeenCalled();
  });
  it("revokes received songs and stops subsequent chunk sends after privacy changes", async () => {
    const f = await fixture(false); await f.sender.share(f.id, ["receiver"]); f.private();
    await f.sender.revoke(f.id, ["receiver"]); await f.flush();
    expect(f.saved).not.toHaveBeenCalled(); expect(f.revoked).toHaveBeenCalledWith("sender", f.id);
  });
  it("replays friends offers and private revokes on reconnection", async () => {
    const f = await fixture(), syncing = f.sender.sync("receiver");
    await f.sender.share(f.id, ["receiver"]); await f.flush(); await syncing; expect(f.saved).toHaveBeenCalledOnce();
    f.private(); await f.sender.sync("receiver"); await f.flush(); expect(f.revoked).toHaveBeenCalledOnce();
  });
  it("never reveals an unshared private song ID during sync or deletion", async () => {
    const f = await fixture(); f.private();
    await f.sender.sync("receiver"); await f.sender.revoke(f.id, ["receiver"]);
    expect(f.sent).toEqual([]);
  });
  it("uses the same encrypted blob for concurrent friend offers", async () => {
    const f = await fixture(false);
    await Promise.all([f.sender.share(f.id, ["first"]), f.sender.share(f.id, ["second"])]);
    const offers = f.sent.filter(msg => msg.t === "ai-song-offer");
    expect(offers).toHaveLength(2);
    expect(offers[0]).toEqual(offers[1]);
  });
  it("rejects ciphertext modification, hash mismatch, magic mismatch and excess bytes", async () => {
    const encrypted = await encryptSong(audio);
    const hash = await songHash(audio);
    const offer: SongOffer = { id: `ai:${hash}`, sha256: hash, bytes: audio.length, title: "曲", mime: "audio/mpeg", cid: "", key: encrypted.key, revision: 1 };
    const tampered = new Uint8Array(encrypted.box); tampered[13] ^= 1;
    await expect(decryptSong(offer, tampered)).rejects.toThrow();
    await expect(decryptSong({ ...offer, sha256: "0".repeat(64) }, encrypted.box)).rejects.toThrow();
    await expect(decryptSong({ ...offer, mime: "audio/wav" }, encrypted.box)).rejects.toThrow();
    await expect(decryptSong(offer, new Uint8Array(SONG_MAX_BYTES + 29))).rejects.toThrow();
    expect(parseSongMessage({ t: "ai-song-offer", v: 1, offer: { ...offer, bytes: SONG_MAX_BYTES + 1 } })).toBeUndefined();
  });
  it("retries missing fragments and discards interrupted transfers", async () => {
    vi.useFakeTimers();
    const f = await fixture(false); await f.sender.share(f.id, ["receiver"]);
    const offer = f.sent.find(msg => msg.t === "ai-song-offer")!;
    await f.receiver.receive("sender", offer);
    await vi.advanceTimersByTimeAsync(4100);
    expect(f.sent.filter(msg => msg.t === "ai-song-fetch")).toHaveLength(4);
    const delayed = await encryptSong(f.bytes);
    await f.receiver.receive("sender", { t: "ai-song-chunk", v: 1, id: f.id, offset: 0, data: btoa(String.fromCharCode(...delayed.box)) });
    expect(f.saved).not.toHaveBeenCalled();
  });
  it("checks song wire shapes before dispatch and excludes AI from ordinary libraries", async () => {
    expect(decodeFriendMessage({ t: "ai-song-revoke", v: 1, id: `ai:${"0".repeat(64)}`, revision: 1 })?.t).toBe("ai-song-revoke");
    expect(decodeFriendMessage({ t: "ai-song-revoke", v: 1, id: "bad" })).toBeUndefined();
    expect(parseSongMessage({ t: "ai-song-chunk", v: 1, id: `ai:${"0".repeat(64)}`, offset: 1, data: "AAAA" })).toBeUndefined();
    expect(friendShare([{ track: { id: `ai:${"0".repeat(64)}`, title: "曲", artist: "", tags: [] }, liked: true, disliked: false, plays: 1, skips: 0, addedAt: 0, shared: true }])).toEqual([]);
  });
});
