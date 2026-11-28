import { afterEach, describe, expect, it, vi } from "vitest";
import { SongSharing, type SongSharingHooks } from "../src/offscreen/ai-song-sharing";
import { encryptSong, songHash } from "../src/offscreen/ai-song-cipher";
import { SongRevisions } from "../src/offscreen/ai-song-revisions";
import type { SongOffer } from "../src/offscreen/ai-song-wire";

const audio = new Uint8Array([73, 68, 51, 0]);
const running: SongSharing[] = [];
afterEach(() => { running.splice(0).forEach(peer => peer.disconnect()); vi.restoreAllMocks(); });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function fixture() {
  const { key, box } = await encryptSong(audio), sha256 = await songHash(audio);
  const offer: SongOffer = { id: `ai:${sha256}`, sha256, bytes: audio.length, title: "曲", mime: "audio/mpeg", cid: "dummy-cid", key, revision: 1 };
  const retrieved = deferred<Uint8Array | null>();
  const saved = vi.fn(async (..._args: Parameters<SongSharingHooks["receive"]>) => {});
  const revoked = vi.fn(async () => {});
  const retrieve = vi.fn(async () => retrieved.promise);
  const hooks: SongSharingHooks = {
    ids: async () => [], enabled: async () => true, get: async () => undefined,
    read: async () => audio, receive: saved, revoke: revoked,
    store: async () => "dummy-cid", retrieve,
  };
  const peer = new SongSharing(hooks, async () => {}, () => true, () => "友達");
  running.push(peer);
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { peer, hooks, offer, box, retrieved, saved, revoked, retrieve, flush };
}

describe("AI song sharing races", () => {
  it("checks consent before recording an offer or retrieving audio", async () => {
    const f = await fixture(), accept = vi.spyOn(SongRevisions.prototype, "accept");
    f.hooks.enabled = async () => false;
    await f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: f.offer });
    expect(accept).not.toHaveBeenCalled(); expect(f.retrieve).not.toHaveBeenCalled();
  });
  it("a revoke wins while the offer waits for its consent check", async () => {
    const f = await fixture(), enabled = deferred<boolean>();
    f.hooks.enabled = async () => enabled.promise;
    const pending = f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: f.offer });
    await f.peer.receive("friend", { t: "ai-song-revoke", v: 1, id: f.offer.id, revision: 2 });
    enabled.resolve(true); await pending;
    expect(f.retrieve).not.toHaveBeenCalled(); expect(f.saved).not.toHaveBeenCalled();
  });
  it("revoke invalidates a pending CID retrieval immediately", async () => {
    const f = await fixture();
    const pending = f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: f.offer });
    await f.flush();
    await f.peer.receive("friend", { t: "ai-song-revoke", v: 1, id: f.offer.id, revision: 2 });
    expect(f.revoked).toHaveBeenCalledOnce();
    f.retrieved.resolve(f.box); await pending;
    expect(f.saved).not.toHaveBeenCalled();
  });
  it("a completed stale retrieval cannot discard the successor transfer", async () => {
    const f = await fixture(), next = deferred<Uint8Array | null>();
    f.retrieve.mockImplementationOnce(async () => f.retrieved.promise).mockImplementationOnce(async () => next.promise);
    const first = f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: f.offer }); await f.flush();
    const second = f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: { ...f.offer, title: "新しい名前", revision: 2 } }); await f.flush();
    f.retrieved.resolve(f.box); await first;
    next.resolve(f.box); await second;
    expect(f.saved).toHaveBeenCalledOnce();
    expect(f.saved.mock.calls[0][2].title).toBe("新しい名前");
  });
  it("the store current guard fails if revoke arrives during a write", async () => {
    const f = await fixture(), writing = deferred<void>();
    let current: (() => boolean) | undefined;
    f.saved.mockImplementation(async (_did, _name, _offer, _bytes, guard) => { current = guard; await writing.promise; expect(guard()).toBe(false); });
    f.retrieved.resolve(f.box);
    const pending = f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: f.offer });
    for (let i = 0; !current && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 0));
    expect(current?.()).toBe(true);
    await f.peer.receive("friend", { t: "ai-song-revoke", v: 1, id: f.offer.id, revision: 2 });
    expect(current?.()).toBe(false);
    writing.resolve(); await pending;
  });
  it("retains the receive budget until a superseded store write settles", async () => {
    const f = await fixture(), writing = deferred<void>();
    let started = false;
    f.saved.mockImplementationOnce(async () => { started = true; await writing.promise; });
    f.retrieved.resolve(f.box);
    const first = f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: f.offer });
    for (let i = 0; !started && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 0));
    expect(started).toBe(true);
    const second = f.peer.receive("friend", { t: "ai-song-offer", v: 1, offer: { ...f.offer, revision: 2 } });
    await f.flush();
    const state = f.peer as unknown as { reservations: Set<unknown> };
    expect(state.reservations.size).toBe(1);
    expect(f.retrieve).toHaveBeenCalledOnce();
    writing.resolve(); await Promise.all([first, second]);
    expect(f.retrieve).toHaveBeenCalledTimes(2);
    expect(f.saved).toHaveBeenCalledTimes(2);
    expect(state.reservations.size).toBe(0);
  });
  it("remembers revoked revisions across restarts and permits a newer explicit share", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const ledger = new SongRevisions(storage);
    expect(ledger.sender("dummy-song", false)).toBe(1);
    expect(ledger.sender("dummy-song", true)).toBe(2);
    expect(new SongRevisions(storage).sender("dummy-song", false)).toBe(3);
    ledger.accept("friend", "dummy-song", 1, false);
    ledger.accept("friend", "dummy-song", 2, true);
    const restored = new SongRevisions(storage);
    expect(restored.accept("friend", "dummy-song", 1, false)).toBeUndefined();
    expect(restored.accept("friend", "dummy-song", 3, false)?.reoffer).toBe(true);
    restored.delivered("friend", "dummy-song", 3);
    expect(restored.accept("friend", "dummy-song", 3, false)?.reoffer).toBe(false);
  });
});
