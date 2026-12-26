import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_PEER_CONNECTED, EVENT_RAW } from "@tik-choco/mistlib-web";
import { FEATURE_DIM, JUKEBOX_ROOM_ID } from "../src/core/constants";
import { OffscreenHost, type NodeTransport, type RoomManager } from "../src/offscreen/host";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import type { PublishMessage } from "../src/shared/messages";

afterEach(() => vi.useRealTimers());
describe("GLOBAL AI host interoperability", () => {
  it.each(["receive", "share"] as const)("exchanges ordinary messages without exposing legacy AI offers with %s peer", async consent => {
    vi.useFakeTimers();
    const handlers = new Map<string, RoomEventHandler>();
    const queue: { from: string; to: string; payload: Parameters<NodeTransport["sendMessage"]>[1] }[] = [];
    const create = (id: string, global: "share" | "receive") => {
      const rooms: RoomManager = {
        ensureReady: async () => {},
        acquire: () => {
          handlers.get(id)?.(EVENT_PEER_CONNECTED, id === "sender" ? "receiver" : "sender", "");
          return { ready: Promise.resolve(), release: () => {} } as ReturnType<RoomManager["acquire"]>;
        },
        subscribe: (room, handler) => { if (room === JUKEBOX_ROOM_ID) handlers.set(id, handler); return () => handlers.delete(id); },
      };
      const host = new OffscreenHost({ sendMessage: (to, payload) => { queue.push({ from: id, to, payload }); }, updatePosition: () => {} },
        vi.fn(), rooms, id);
      const message: PublishMessage & { globalAiSongs: unknown[] } = { target: "offscreen", type: "publish", nodeId: id, rev: 1, global,
        profile: { vector: Array(FEATURE_DIM).fill(0), position: [0, 0, 0] }, tracks: [],
        globalAiSongs: id === "sender" ? [{ id: `ai:${"a".repeat(64)}`, partId: "dummy-part", globalShare: true, title: "曲", bytes: 3, mime: "audio/mpeg" }] : [] };
      host.publish(message);
      return host;
    };
    const sender = create("sender", "share"); const receiver = create("receiver", consent);
    await sender.start(); await receiver.start();
    handlers.get("sender")!(EVENT_RAW, "receiver", JSON.stringify({ t: "gai-list-req" }));
    handlers.get("receiver")!(EVENT_RAW, "sender", JSON.stringify({ t: "gai-list", rev: 1, songs: [] }));
    const sent: typeof queue = [];
    while (queue.length) {
      const item = queue.shift()!;
      sent.push(item);
      for (const [id, handler] of handlers) if (id !== item.from && (!item.to || item.to === id)) handler(EVENT_RAW, item.from, item.payload);
    }
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent)).not.toMatch(/gai-|dummy-part|曲/);
    sender.stop(); receiver.stop();
  });
});
