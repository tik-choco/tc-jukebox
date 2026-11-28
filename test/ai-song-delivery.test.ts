import { afterEach, describe, expect, it, vi } from "vitest";
import { SongDelivery } from "../src/offscreen/ai-song-delivery";
import { SongSharing, type ShareableSong, type SongSharingHooks } from "../src/offscreen/ai-song-sharing";
import { songHash } from "../src/offscreen/ai-song-cipher";
import type { SongMessage } from "../src/offscreen/ai-song-wire";

const running: SongSharing[] = [];
afterEach(() => { running.splice(0).forEach(peer => peer.disconnect()); vi.useRealTimers(); });

describe("AI song delivery backpressure", () => {
  it("cold-syncs three songs sequentially through a delayed CID and chunk fallback", async () => {
    const songs = new Map<string, ShareableSong>(), parts = new Map<string, Uint8Array>(), blobs = new Map<string, Uint8Array>();
    for (let i = 0; i < 3; i++) {
      const bytes = new Uint8Array([73, 68, 51, i]), hash = await songHash(bytes), id = `ai:${hash}`, partId = `f:${hash}`;
      songs.set(id, { id, title: `曲 ${i + 1}`, mime: "audio/mpeg", bytes: bytes.length, partId, visibility: "friends" });
      parts.set(partId, bytes);
    }
    let resolveFirst!: (bytes: Uint8Array | null) => void;
    const firstCid = new Promise<Uint8Array | null>(resolve => { resolveFirst = resolve; });
    const saved: string[] = [], offered: string[] = [], failures: unknown[] = [], messages: SongMessage[] = [];
    const retrieve = vi.fn(async () => retrieve.mock.calls.length === 1 ? firstCid : null);
    const hooks: SongSharingHooks = {
      ids: async () => [...songs.keys()], enabled: async () => true, get: async id => songs.get(id),
      read: async id => parts.get(id) ?? null, receive: async () => {}, revoke: async () => {},
      store: async bytes => { const cid = `dummy-cid-${blobs.size}`; blobs.set(cid, bytes); return cid; }, retrieve: async () => null,
    };
    const sender = new SongSharing(hooks, async (_, message) => {
      messages.push(message);
      if (message.t === "ai-song-offer") { offered.push(message.offer.id); expect(saved.length).toBe(offered.length - 1); }
      queueMicrotask(() => { void receiver.receive("sender", message).catch(error => failures.push(error)); });
    }, () => true, () => "友達");
    const receiver = new SongSharing({ ...hooks, ids: async () => [], get: async () => undefined,
      retrieve, receive: async (_did, _name, offer, _bytes, current) => { if (current()) saved.push(offer.id); },
    }, async (_, message) => {
      messages.push(message);
      queueMicrotask(() => { void sender.receive("receiver", message).catch(error => failures.push(error)); });
    }, () => true, () => "友達");
    running.push(sender, receiver);
    const syncing = sender.sync("receiver");
    await vi.waitFor(() => expect(retrieve).toHaveBeenCalledOnce());
    expect(offered).toHaveLength(1); expect(saved).toHaveLength(0);
    resolveFirst(blobs.get("dummy-cid-0")!);
    await syncing;
    expect(saved).toEqual([...songs.keys()]); expect(failures).toEqual([]);
    expect(messages.filter(message => message.t === "ai-song-fetch")).toHaveLength(2);
    expect(messages.filter(message => message.t === "ai-song-ack" && message.status === "done")).toHaveLength(3);
  });

  it("retries a busy receiver while bounding active deliveries and elapsed time", async () => {
    vi.useFakeTimers();
    const delivery = new SongDelivery(), calls: string[] = [];
    const run = (id: string) => async (ready: (revision: number) => boolean) => { ready(1); calls.push(id); };
    await delivery.enqueue("friend", "first", run("first"));
    const second = delivery.enqueue("friend", "second", run("second"));
    expect(calls).toEqual(["first"]);
    delivery.acknowledge("friend", "first", 1, "busy");
    await vi.advanceTimersByTimeAsync(0);
    await second;
    expect(calls).toEqual(["first", "second"]);
    delivery.acknowledge("friend", "second", 1, "done");
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["first", "second", "first"]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await delivery.wait("friend", "first");
    expect(delivery.pinned("first")).toBe(false);
  });

  it("cancels waiting and active songs on revoke or disconnect", async () => {
    const delivery = new SongDelivery(), called = vi.fn(async (ready: (revision: number) => boolean) => { ready(1); });
    await delivery.enqueue("friend", "first", called);
    const second = delivery.enqueue("friend", "second", called);
    delivery.cancel("friend"); await second;
    expect(called).toHaveBeenCalledOnce(); expect(delivery.pinned("first")).toBe(false);
    await delivery.enqueue("friend", "third", called);
    delivery.cancel(undefined, "third");
    expect(delivery.pinned("third")).toBe(false);
  });
});
