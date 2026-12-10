import { acquireRoom, ensureNode, subscribeRoom } from "@tik-choco/mistseed";
import { MistaiError } from "@tik-choco/mistai";
import type { RoomLease, RoomEventHandler } from "@tik-choco/mistseed";
import {
  DELIVERY_RELIABLE, EVENT_ALL_CONNECTIONS_LOST, EVENT_AOI_ENTERED, EVENT_AOI_LEFT,
  EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW, EVENT_ROOM_JOIN_FAILED, EVENT_ROOM_LEFT,
} from "@tik-choco/mistlib-web";
import { JUKEBOX_ROOM_ID } from "../core/constants";
import type { OffscreenEvent, PublishMessage } from "../shared/messages";
import { ProtocolHost } from "./protocol";
import { AiNetwork } from "./ai-network";
import type { AiMessage } from "../shared/ai-config";
import { GlobalAiSongs, type GlobalAiOptions } from "./global-ai-songs";
import { globalAiEnvelope } from "./global-ai-wire";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { recordRoomEvent, recordWire } from "./network-diagnostics";
import { createTopologyRefreshThrottle, isTopologyRefresh } from "./topology-refresh";
import { connectionRetryDelay, MAX_CONNECTION_RETRIES } from "../shared/connection-retry";

export interface NodeTransport {
  isRoomJoined?(room: string): boolean;
  sendMessage(to: string, payload: string | Uint8Array, delivery: typeof DELIVERY_RELIABLE, room: string): void;
  updatePosition(x: number, y: number, z: number, room: string): void;
}

export interface RoomManager {
  ensureReady(): Promise<unknown>;
  acquire(room: string): RoomLease;
  subscribe(room: string, handler: RoomEventHandler): () => void;
}

export const sharedRooms: RoomManager = { ensureReady: ensureNode, acquire: acquireRoom, subscribe: subscribeRoom };

export { isTopologyRefresh };

export async function deadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error("errRoomJoinTimeout");
        error.name = "TimeoutError";
        reject(error);
      }, ms);
    })]);
  } finally { clearTimeout(timer); }
}

export const retryDelay = (attempt: number): number => connectionRetryDelay(attempt, 1_000);
/** A room must stay joined this long before a later loss restarts the retry delay from its first step. */
export const STABLE_CONNECTION_MS = 60_000;
/** Wait at least this long before republishing GLOBAL discovery after wake or online. */
const WAKE_REJOIN_DELAY_MS = 30_000;
const statusReasons = { offline: "global-left", connecting: "global-joining", online: "global-joined", error: "global-join-failed" } as const;

export class OffscreenHost {
  readonly globalAi: GlobalAiSongs;
  private readonly protocol: ProtocolHost;
  private readonly ai = new Map<string, AiNetwork>();
  private aiRoomIds: string[] = [];
  private joined = false;
  private stopped = false;
  private joining = false;
  private joinGeneration = 0;
  private initialized = false;
  private started = false;
  private global: "off" | "receive" | "share" = "off";
  private attempt = 0;
  private joinedAt?: number;
  private retry?: ReturnType<typeof setTimeout>;
  private announce?: ReturnType<typeof setInterval>;
  private lease?: RoomLease;
  private unsubscribe?: () => void;
  private readonly globalPeers = new Set<string>();
  private readonly topologyRefresh = createTopologyRefreshThrottle(() => this.protocol.hello(),
    () => this.joined && this.node.isRoomJoined?.(JUKEBOX_ROOM_ID) === true);

  constructor(private readonly node: NodeTransport, private readonly notify: (event: OffscreenEvent) => unknown,
    private readonly rooms: RoomManager = sharedRooms, private readonly selfPeerId?: string, globalAiOptions?: GlobalAiOptions) {
    this.globalAi = new GlobalAiSongs((peer, message) => {
      try {
        if (this.joined) {
          const payload = JSON.stringify(message);
          recordWire("GLOBAL", peer, "send", payload);
          node.sendMessage(peer, payload, DELIVERY_RELIABLE, JUKEBOX_ROOM_ID);
        }
      } catch (error) {
        networkDiagnostics.record("p2p", "warn", () => ({ event: "send-failed", room: "GLOBAL", error }));
      }
    }, globalAiOptions ?? { read: async () => undefined, onCatalog: () => {} });
    this.protocol = new ProtocolHost({
      sendMessage: (to, payload) => {
        if (this.joined) node.sendMessage(to, payload, DELIVERY_RELIABLE, JUKEBOX_ROOM_ID);
      },
      updatePosition: (x, y, z) => {
        if (this.joined) node.updatePosition(x, y, z, JUKEBOX_ROOM_ID);
      },
    }, notify, Date.now, selfPeerId, globalAiOptions ? peer => this.globalAi.hello(peer) : undefined);
  }

  async start(): Promise<void> {
    this.started = true;
    this.announce = setInterval(() => {
      if (this.joined) {
        this.protocol.hello();
        this.status("online");
      }
    }, 60_000);
    await this.join();
  }

  rejoin(manual = false): void {
    if (this.stopped || !this.started || this.global === "off") return;
    if (this.hasConnectedPeers()) {
      networkDiagnostics.record("p2p", "info", () => ({ event: "ignored", room: "GLOBAL", reason: "rejoin-connected" }));
      this.status("online");
      return;
    }
    if (this.joining || this.retry !== undefined || (!this.joined && !manual)) {
      networkDiagnostics.record("p2p", "info", () => ({ event: "ignored", room: "GLOBAL", reason: "rejoin-cooldown" }));
      return;
    }
    if (manual && this.attempt >= MAX_CONNECTION_RETRIES) this.attempt = 0;
    this.scheduleRetry(manual ? 0 : WAKE_REJOIN_DELAY_MS);
  }

  private hasConnectedPeers(): boolean {
    return this.joined && this.globalPeers.size > 0 && this.node.isRoomJoined?.(JUKEBOX_ROOM_ID) === true;
  }

  publish(message: PublishMessage): void {
    const previous = this.global;
    this.global = message.global ?? "off";
    this.globalAi.publish(this.global, message.globalAiSongs ?? []);
    this.protocol.publish(message);
    this.aiRoomIds = [...new Set(message.aiRoomIds ?? (message.aiRoomId ? [message.aiRoomId] : []))];
    if (this.initialized) this.reconcileAiRooms();
    if (this.global === "off") {
      this.attempt = 0;
      this.joinedAt = undefined;
      this.joined = false;
      this.globalAi.stopSession();
      this.protocol.disconnect();
      clearTimeout(this.retry);
      this.retry = undefined;
      this.releaseRoom();
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      if (previous !== "off") this.status("offline");
    } else if (previous === "off" && this.started) void this.join();
  }

  requestAi(roomId: string, messages: AiMessage[], model?: string, signal?: AbortSignal, reasoningEffort?: string): Promise<string> {
    const consumer = this.ai.get(roomId);
    if (!consumer) return Promise.reject(new MistaiError("PROVIDER_DISCONNECTED", ""));
    return consumer.request(messages, model, signal, reasoningEffort);
  }

  private reconcileAiRooms(): void {
    const rooms = new Set(this.aiRoomIds.filter(room => room && room.length <= 128 && room !== JUKEBOX_ROOM_ID));
    for (const [room, consumer] of this.ai) {
      if (rooms.has(room)) continue;
      this.ai.delete(room);
      consumer.disconnect();
    }
    for (const room of rooms) {
      if (this.ai.has(room)) continue;
      const consumer = new AiNetwork(this.node, (roomId, providers, roomStatus) => {
        this.notify({ target: "background", type: "ai-providers", roomId, providers, roomStatus });
      }, this.rooms);
      this.ai.set(room, consumer);
      void consumer.setRoom(room);
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.joined = false;
    this.globalAi.stopSession();
    this.protocol.disconnect();
    for (const consumer of this.ai.values()) consumer.disconnect();
    this.ai.clear();
    clearTimeout(this.retry);
    clearInterval(this.announce);
    this.releaseRoom();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private status(status: "offline" | "connecting" | "online" | "error", reason?: "all-connections-lost"): void {
    const statusReason = reason ?? statusReasons[status];
    networkDiagnostics.record("status", "info", () => ({ event: "network-status", room: "GLOBAL", status, reason: statusReason }));
    this.notify({ target: "background", type: "net-status", status, reason: statusReason });
  }

  private async join(): Promise<void> {
    if (this.stopped || this.joining) return;
    this.releaseRoom();
    const generation = ++this.joinGeneration;
    let lease: RoomLease | undefined;
    this.joining = true;
    if (this.global !== "off") this.status("connecting");
    try {
      if (!this.initialized) {
        networkDiagnostics.record("p2p", "info", () => ({ event: "initialization-start", room: "GLOBAL" }));
        await this.rooms.ensureReady();
        if (generation !== this.joinGeneration) return;
        this.initialized = true;
        networkDiagnostics.record("p2p", "info", () => ({ event: "initialization-ready", room: "GLOBAL" }));
        if (!this.stopped) this.reconcileAiRooms();
      }
      if (generation !== this.joinGeneration) return;
      if (this.global === "off") return;
      this.unsubscribe ??= this.rooms.subscribe(JUKEBOX_ROOM_ID, (type, from, payload) => this.event(type, from, payload));
      networkDiagnostics.record("p2p", "info", () => ({ event: "join-start", room: "GLOBAL" }));
      lease = this.rooms.acquire(JUKEBOX_ROOM_ID);
      if (generation !== this.joinGeneration) {
        lease.release();
        return;
      }
      this.lease = lease;
      await deadline(lease.ready ?? Promise.resolve(), 30_000);
      if (generation !== this.joinGeneration || lease !== this.lease) return;
      this.onJoined();
    } catch (error) {
      if (generation !== this.joinGeneration || lease !== this.lease) return;
      networkDiagnostics.record("p2p", "error", () => ({ event: "join-failed", room: "GLOBAL", error }));
      this.joined = false;
      this.globalAi.stopSession();
      this.protocol.disconnect();
      this.status("error");
      this.releaseRoom();
      this.retryAfterLoss();
    } finally {
      if (generation === this.joinGeneration) this.joining = false;
    }
  }

  private retryAfterLoss(): void {
    if (this.joinedAt !== undefined && Date.now() - this.joinedAt >= STABLE_CONNECTION_MS) this.attempt = 0;
    this.joinedAt = undefined;
    this.scheduleRetry();
  }

  private scheduleRetry(minimumDelay = 0): void {
    if (this.stopped || this.global === "off" || this.retry !== undefined || this.attempt >= MAX_CONNECTION_RETRIES) return;
    const delayMs = Math.max(minimumDelay, retryDelay(this.attempt));
    networkDiagnostics.record("p2p", "info", () => ({ event: "retry", room: "GLOBAL", delayMs }));
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (this.hasConnectedPeers()) return;
      this.attempt++;
      this.joinedAt = undefined;
      if (this.joined) {
        this.joined = false;
        this.globalAi.stopSession();
        this.protocol.disconnect();
      }
      void this.join();
    }, delayMs);
  }

  private onJoined(): void {
    if (this.joined || this.stopped || this.global === "off") return;
    this.joined = true;
    networkDiagnostics.record("p2p", "info", () => ({ event: "joined", room: "GLOBAL" }));
    this.globalAi.startSession();
    for (const peer of this.globalPeers) this.globalAi.peerConnected(peer);
    // Keep the backoff until the session proves stable, so a join that drops at once cannot rejoin every second.
    this.joinedAt = Date.now();
    clearTimeout(this.retry);
    this.retry = undefined;
    this.status("online");
    this.protocol.position();
    this.protocol.hello();
  }

  private releaseRoom(): void {
    this.topologyRefresh.reset();
    this.globalPeers.clear();
    this.joinGeneration++;
    this.joining = false;
    const lease = this.lease;
    this.lease = undefined;
    if (lease) networkDiagnostics.record("p2p", "info", () => ({ event: "leave", room: "GLOBAL" }));
    lease?.release();
  }

  private event(type: number, from: string, payload: unknown): void {
    if (this.stopped || this.global === "off") return;
    if (type !== EVENT_RAW) recordRoomEvent("GLOBAL", type, from, payload);
    if (type === EVENT_ROOM_LEFT) this.topologyRefresh.reset();
    if (isTopologyRefresh(type, from, payload)) {
      if (this.node.isRoomJoined?.(JUKEBOX_ROOM_ID)) {
        if (this.joined) this.topologyRefresh.request();
        return;
      }
      type = EVENT_ALL_CONNECTIONS_LOST;
    }
    switch (type) {
      case EVENT_RAW:
        if (this.joined && from && from !== this.selfPeerId) {
          if (globalAiEnvelope(payload)) this.globalAi.receive(from, payload);
          else this.protocol.receive(from, payload);
        }
        break;
      case EVENT_PEER_CONNECTED:
        this.globalPeers.add(from);
        this.globalAi.peerConnected(from);
        this.protocol.hello(from); break;
      case EVENT_PEER_DISCONNECTED:
        this.globalPeers.delete(from);
        this.protocol.peerLeft(from);
        this.globalAi.peerLeft(from);
        this.notify({ target: "background", type: "peer-left", id: from }); break;
      case EVENT_AOI_ENTERED:
      case EVENT_AOI_LEFT:
        if (this.global !== "share") break;
        this.notify({ target: "background", type: "peer-aoi", id: from, nearby: type === EVENT_AOI_ENTERED }); break;
      case EVENT_ROOM_JOIN_FAILED:
      case EVENT_ALL_CONNECTIONS_LOST:
        if (!this.lease && !this.joining) break;
        this.joined = false;
        this.globalAi.stopSession();
        this.protocol.disconnect();
        this.releaseRoom();
        this.status(type === EVENT_ROOM_JOIN_FAILED ? "error" : "offline", type === EVENT_ALL_CONNECTIONS_LOST ? "all-connections-lost" : undefined);
        this.retryAfterLoss(); break;
    }
  }
}
