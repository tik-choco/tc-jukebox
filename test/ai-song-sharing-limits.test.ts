import { afterEach, describe, expect, it, vi } from "vitest";
import { SongSharing, type SongSharingHooks } from "../src/offscreen/ai-song-sharing";
import { encodeSongBytes, SONG_FRAGMENT_BYTES, SONG_MAX_BYTES, type SongMessage, type SongOffer } from "../src/offscreen/ai-song-wire";

const running: SongSharing[] = [];
afterEach(() => { running.splice(0).forEach(peer => peer.disconnect()); vi.useRealTimers(); });
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
function fixture(sendMessage: (message: SongMessage) => Promise<void> = async () => {}) {
  const pending: { resolve: (bytes: Uint8Array | null) => void; signal?: AbortSignal }[] = [];
  const sent: SongMessage[] = [];
  const retrieve = vi.fn((_cid: string, signal?: AbortSignal) => new Promise<Uint8Array | null>(resolve => { pending.push({ resolve, signal }); }));
  const hooks: SongSharingHooks = {
    ids: async () => [], enabled: async () => true, get: async () => undefined,
    read: async () => null, receive: async () => {}, revoke: async () => {}, store: async () => "", retrieve,
  };
  const peer = new SongSharing(hooks, async (_did, message) => {
    sent.push(message);
    await sendMessage(message);
  }, () => true, () => "friend");
  running.push(peer);
  const state = peer as unknown as {
    incoming: Map<string, { bytes?: Uint8Array; offer: SongOffer; pending?: Promise<unknown> }>;
    reservations: Set<{ did: string; bytes: number }>;
  };
  const offer = (id = "a", bytes = SONG_FRAGMENT_BYTES * 2, revision = 1): SongOffer => ({
    id: `ai:${id.repeat(64)}`, sha256: id.repeat(64), bytes, revision,
    title: "dummy", mime: "audio/mpeg", cid: "dummy-cid", key: "A".repeat(43) + "=",
  });
  const send = (did: string, value: SongOffer) => peer.receive(did, { t: "ai-song-offer", v: 1, offer: value });
  return { peer, state, pending, sent, retrieve, hooks, offer, send };
}

describe("AI song receive budgets", () => {
  it("coalesces ten concurrent duplicate offers without allocating receive buffers", async () => {
    const f = fixture();
    const tasks = Array.from({ length: 10 }, () => f.send("friend", f.offer("a", SONG_MAX_BYTES)));
    await flush();
    expect(f.retrieve).toHaveBeenCalledOnce();
    expect(f.state.incoming.size).toBe(1);
    expect(f.state.reservations.size).toBe(1);
    expect([...f.state.incoming.values()].every(incoming => incoming.bytes === undefined)).toBe(true);
    f.pending[0].resolve(null); await Promise.all(tasks);
    expect(f.sent.filter(message => message.t === "ai-song-fetch")).toHaveLength(1);
    await Promise.all(Array.from({ length: 10 }, () => f.send("friend", f.offer("a", SONG_MAX_BYTES))));
    expect(f.retrieve).toHaveBeenCalledOnce();
    expect(f.state.reservations.size).toBe(1);
  });

  it("allocates only after the first fragment and drops it before a newer revision", async () => {
    const f = fixture(), initial = { ...f.offer(), cid: "" };
    await f.send("friend", initial);
    expect([...f.state.incoming.values()][0].bytes).toBeUndefined();
    await f.peer.receive("friend", { t: "ai-song-chunk", v: 1, id: initial.id, offset: 0, data: encodeSongBytes(new Uint8Array(SONG_FRAGMENT_BYTES)) });
    const old = [...f.state.incoming.values()][0];
    expect(old.bytes?.length).toBe(initial.bytes + 28);
    await f.send("friend", { ...initial, revision: 2 });
    expect(old.bytes).toBeUndefined();
    expect([...f.state.incoming.values()][0].offer.revision).toBe(2);
    expect([...f.state.incoming.values()][0].bytes).toBeUndefined();
    expect(f.state.reservations.size).toBe(1);
  });

  it("aborts the superseded CID wait and keeps late native reads charged", async () => {
    const f = fixture();
    const first = f.send("friend", f.offer()); await flush();
    const second = f.send("friend", f.offer("a", SONG_FRAGMENT_BYTES * 2, 2)); await flush();
    expect(f.pending[0].signal?.aborted).toBe(true);
    await first;
    expect(f.state.reservations.size).toBe(1);
    expect(f.retrieve).toHaveBeenCalledOnce();
    expect([...f.state.incoming.values()][0].offer.revision).toBe(2);
    f.pending[0].resolve(null); await flush();
    expect(f.state.reservations.size).toBe(1);
    expect(f.retrieve).toHaveBeenCalledTimes(2);
    f.pending[1].resolve(null); await second;
    expect(f.sent.filter(message => message.t === "ai-song-fetch")).toHaveLength(1);
  });

  it("charges pending CID reads against sender and global limits", async () => {
    const f = fixture();
    const first = f.send("first", f.offer("a", SONG_MAX_BYTES)); await flush();
    await f.send("first", f.offer("b", 1));
    const second = f.send("second", f.offer("c", SONG_MAX_BYTES)); await flush();
    await f.send("third", f.offer("d", 1));
    expect(f.retrieve).toHaveBeenCalledTimes(2);
    expect(f.sent.filter(message => message.t === "ai-song-ack" && message.status === "busy")).toHaveLength(2);
    expect([...f.state.reservations].reduce((total, reservation) => total + reservation.bytes, 0)).toBe(2 * (SONG_MAX_BYTES + 28));
    f.pending.forEach(item => item.resolve(null)); await Promise.all([first, second]);
  });

  it("retains the native CID budget when its deadline starts fragment fallback", async () => {
    vi.useFakeTimers();
    const f = fixture(), pending = f.send("friend", f.offer()); await flush();
    await vi.advanceTimersByTimeAsync(10_000); await pending;
    expect(f.state.reservations.size).toBe(2);
    f.peer.disconnect("friend");
    expect(f.state.reservations.size).toBe(1);
    f.pending[0].resolve(null); await flush();
    expect(f.state.reservations.size).toBe(0);
  });

  it("releases late CID results during fallback", async () => {
    vi.useFakeTimers();
    const f = fixture(), pending = f.send("friend", f.offer()); await flush();
    await vi.advanceTimersByTimeAsync(10_000); await pending;
    f.pending[0].resolve(new Uint8Array([1, 2, 3])); await flush();
    expect(f.state.reservations.size).toBe(1);
    expect([...f.state.incoming.values()][0].pending).toBeUndefined();
  });

  it("releases receive capacity when a fragment request fails to send", async () => {
    const f = fixture(async () => { throw new Error("room unavailable"); });
    await f.send("friend", { ...f.offer(), cid: "" });
    expect(f.state.incoming.size).toBe(0);
    expect(f.state.reservations.size).toBe(0);
  });

  it("hands off a maximum-sized native read before starting its replacement", async () => {
    const f = fixture();
    const first = f.send("friend", f.offer("a", SONG_MAX_BYTES)); await flush();
    const second = f.send("friend", f.offer("a", SONG_MAX_BYTES, 2)); await flush();
    await first;
    expect(f.retrieve).toHaveBeenCalledOnce();
    expect(f.state.reservations.size).toBe(1);
    f.pending[0].resolve(null); await flush();
    expect(f.retrieve).toHaveBeenCalledTimes(2);
    f.pending[1].resolve(null); await second;
    expect(f.sent.filter(message => message.t === "ai-song-fetch")).toHaveLength(1);
  });

  it("defers maximum-sized fallback until the native read settles within its budget", async () => {
    vi.useFakeTimers();
    const f = fixture(), pending = f.send("friend", f.offer("a", SONG_MAX_BYTES)); await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.sent).toEqual([]);
    expect(f.state.reservations.size).toBe(1);
    f.pending[0].resolve(null); await pending;
    expect(f.sent.filter(message => message.t === "ai-song-fetch")).toHaveLength(1);
    expect(f.state.reservations.size).toBe(1);
  });

  it("serializes offer admission per sender while leaving revokes unblocked", async () => {
    const f = fixture();
    let enabled!: (value: boolean) => void;
    f.hooks.enabled = vi.fn(() => new Promise<boolean>(resolve => { enabled = resolve; }));
    const first = f.send("friend", f.offer());
    const second = f.send("friend", f.offer("b")); await flush();
    expect(f.hooks.enabled).toHaveBeenCalledOnce();
    await f.peer.receive("friend", { t: "ai-song-revoke", v: 1, id: f.offer().id, revision: 2 });
    f.hooks.enabled = async () => true;
    enabled(true); await first; await flush();
    expect(f.retrieve).toHaveBeenCalledOnce();
    expect(f.state.incoming.has(`friend\n${f.offer().id}`)).toBe(false);
    f.pending[0].resolve(null); await second;
  });
});
