import { ConsumerService, decode, encode, formatMistaiError, helloServices, MESSAGES_JA, MistaiError } from "@tik-choco/mistai";
import type { ProtocolMessage } from "@tik-choco/mistai";
import { DELIVERY_RELIABLE, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED,
  EVENT_PEER_DISCONNECTED, EVENT_RAW, EVENT_ROOM_JOIN_FAILED } from "@tik-choco/mistlib-web";
import { JUKEBOX_ROOM_ID } from "../core/constants";
import type { AiMessage, AiProvider } from "../shared/ai-config";
import { isTopologyRefresh, sharedRooms } from "./host";
import type { NodeTransport, RoomManager } from "./host";
import type { RoomLease } from "@tik-choco/mistseed";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { recordRoomEvent, recordWire } from "./network-diagnostics";
import { parseModelInfo } from "../shared/ai-song-response";

const MAX_WIRE_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 131_072;
const REQUEST_TIMEOUT_MS = 200_000;
const PROVIDER_HELLO_INTERVAL_MS = 5_000;
const PROVIDER_NOTIFY_DELAY_MS = 1_000;
const MAX_PROVIDERS = 32;
const MAX_TRACKED_ADVERTISEMENTS = 128;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
function unavailable(error?: unknown): Error {
  // Remote text can contain request content or credentials. Only translate local codes.
  const local = error instanceof MistaiError && error.code !== "REMOTE_ERROR" ? error : undefined;
  return new Error(formatMistaiError(local, MESSAGES_JA, "AI の提供者に接続できませんでした"));
}

/** One consumer on the existing node. All messages remain scoped to its AI room. */
export class AiNetwork {
  private room = "";
  private joined = false;
  private generation = 0;
  private joinGeneration = 0;
  private readonly providers = new Map<string, AiProvider>();
  private readonly advertisements = new Map<string, { signature: string; processedAt: number; seenAt: number }>();
  private readonly consumer: ConsumerService;
  private active?: { peerId: string; id: string; bytes: number; chunks: number };
  private nextProvider = 0;
  private announce?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setTimeout>;
  private providerNotification?: ReturnType<typeof setTimeout>;
  private lease?: RoomLease;
  private unsubscribe?: () => void;

  constructor(private readonly node: NodeTransport, private readonly changed: (roomId: string, providers: AiProvider[], status: "connecting" | "online" | "error") => void,
    private readonly rooms: RoomManager = sharedRooms) {
    this.consumer = new ConsumerService((to, message) => {
      if (message.type === "llm_request" && this.active) this.active.id = message.id;
      this.send(to, message);
    });
  }

  get roomId(): string { return this.room; }

  async setRoom(roomId: string): Promise<void> {
    const room = roomId.trim();
    if (room === this.room) return;
    this.disconnect();
    if (!room || room.length > 128 || room === JUKEBOX_ROOM_ID) return;
    this.room = room;
    this.unsubscribe = this.rooms.subscribe(room, (type, from, payload) => this.event(type, from, payload, room));
    this.changed(room, [], "connecting");
    const generation = this.generation;
    this.announce = setInterval(() => { if (this.joined) this.hello(); }, 60_000);
    await this.join(generation);
  }

  disconnect(): void {
    const previous = this.room;
    this.generation++;
    this.room = "";
    this.joined = false;
    clearInterval(this.announce);
    clearTimeout(this.retry);
    clearTimeout(this.providerNotification);
    this.retry = undefined;
    this.providerNotification = undefined;
    this.consumer.rejectAll(unavailable());
    this.active = undefined;
    this.nextProvider = 0;
    this.providers.clear();
    this.advertisements.clear();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.releaseRoom();
    if (previous) {
      this.changed(previous, [], "error");
    }
  }

  async request(messages: AiMessage[], model?: string, signal?: AbortSignal, reasoningEffort = "none"): Promise<string> {
    signal?.throwIfAborted();
    if (!this.joined || this.active || !Array.isArray(messages) || !messages.length || messages.length > 4
      || messages.some(message => !message || !["system", "user", "assistant"].includes(message.role)
        || typeof message.content !== "string" || message.content.length > 40_000)
      || (model !== undefined && (typeof model !== "string" || model.length > 200))
      || typeof reasoningEffort !== "string" || reasoningEffort.length > 32) throw unavailable();
    const providers = [...this.providers.values()];
    const matching = model ? providers.filter(item => item.models.includes(model)) : providers;
    const candidates = matching.length ? matching : providers.filter(item => !item.models.length);
    if (!candidates.length) throw unavailable();
    const provider = candidates[this.nextProvider++ % candidates.length];
    const active = { peerId: provider.peerId, id: "", bytes: 0, chunks: 0 };
    this.active = active;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => { this.consumer.rejectAll(unavailable()); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await Promise.race([
        this.consumer.request(provider.peerId, messages, {
          ...(model && provider.models.includes(model) ? { model } : {}), reasoningEffort, timeoutMs: REQUEST_TIMEOUT_MS,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            this.consumer.rejectAll(unavailable());
            reject(unavailable());
          }, REQUEST_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      throw unavailable(error);
    } finally {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timer);
      if (this.active === active) {
        this.active = undefined;
        this.consumer.rejectAll(unavailable());
      }
    }
  }

  event(type: number, from: string, payload: unknown, room: string): void {
    if (!this.room || room !== this.room) return;
    if (type !== EVENT_RAW) recordRoomEvent("AI", type, from);
    if (isTopologyRefresh(type, from, payload)) {
      if (this.node.isRoomJoined?.(this.room)) {
        if (this.joined) this.hello();
        return;
      }
      type = EVENT_ALL_CONNECTIONS_LOST;
    }
    if (type === EVENT_ALL_CONNECTIONS_LOST || type === EVENT_ROOM_JOIN_FAILED) {
      this.joined = false;
      this.releaseRoom();
      this.providers.clear();
      this.advertisements.clear();
      clearTimeout(this.providerNotification);
      this.providerNotification = undefined;
      this.consumer.rejectAll(unavailable());
      this.changed(this.room, [], "error");
      this.scheduleRetry(this.generation);
    } else if (type === EVENT_PEER_DISCONNECTED) {
      const removed = this.providers.delete(from);
      this.consumer.rejectByProvider(from, unavailable());
      if (removed) this.notifyProviders();
    } else if (type === EVENT_PEER_CONNECTED && this.joined) {
      this.hello(from);
    } else if (type === EVENT_RAW && this.joined) {
      this.receive(from, payload);
    }
  }

  private async join(generation: number): Promise<void> {
    const room = this.room;
    if (generation !== this.generation || !room) return;
    this.releaseRoom();
    const joinGeneration = ++this.joinGeneration;
    let lease: RoomLease | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      networkDiagnostics.record("p2p", "info", () => ({ event: "join-start", room: "AI" }));
      lease = this.rooms.acquire(room);
      if (generation !== this.generation || joinGeneration !== this.joinGeneration) {
        lease.release();
        return;
      }
      this.lease = lease;
      const joining = lease.ready ?? Promise.resolve();
      await Promise.race([joining, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unavailable()), 30_000);
      })]);
      if (generation !== this.generation || joinGeneration !== this.joinGeneration || this.lease !== lease) return;
      this.joined = true;
      networkDiagnostics.record("p2p", "info", () => ({ event: "joined", room: "AI" }));
      this.hello();
      if (this.joined) this.changed(room, [...this.providers.values()], "online");
    } catch (error) {
      networkDiagnostics.record("p2p", "warn", () => ({ event: "join-failed", room: "AI", error }));
      if (generation === this.generation && joinGeneration === this.joinGeneration && this.lease === lease) {
        this.joined = false;
        this.releaseRoom();
        this.changed(room, [], "error");
        this.scheduleRetry(generation);
      }
    } finally { clearTimeout(timer); }
  }

  private releaseRoom(): void {
    this.joinGeneration++;
    const lease = this.lease;
    this.lease = undefined;
    if (lease) networkDiagnostics.record("p2p", "info", () => ({ event: "leave", room: "AI" }));
    lease?.release();
  }

  private scheduleRetry(generation: number): void {
    if (this.retry || !this.room) return;
    networkDiagnostics.record("p2p", "info", () => ({ event: "retry", room: "AI", delayMs: 5000 }));
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (generation === this.generation) void this.join(generation);
    }, 5000);
  }

  private hello(to = ""): void {
    try { this.send(to, { v: 1, type: "consumer_hello" }); }
    catch {
      this.joined = false;
      this.changed(this.room, [...this.providers.values()], "error");
      this.scheduleRetry(this.generation);
    }
  }

  private send(to: string, message: ProtocolMessage): void {
    if (!this.joined) throw unavailable();
    const wire = encode(message);
    if (wire.byteLength > MAX_WIRE_BYTES) throw unavailable();
    recordWire("AI", to, "send", wire);
    this.node.sendMessage(to, new TextDecoder().decode(wire), DELIVERY_RELIABLE, this.room);
  }

  private notifyProviders(): void {
    if (this.providerNotification) return;
    this.providerNotification = setTimeout(() => {
      this.providerNotification = undefined;
      this.changed(this.room, [...this.providers.values()], this.joined ? "online" : "error");
    }, PROVIDER_NOTIFY_DELAY_MS);
  }

  private receive(from: string, payload: unknown): void {
    if (!from || from.length > 200 || (typeof payload !== "string" && !(payload instanceof Uint8Array))) {
      recordWire("AI", "", "receive", payload, "format");
      return;
    }
    if (typeof payload === "string" && payload.length > MAX_WIRE_BYTES) {
      recordWire("AI", from, "receive", payload, "length");
      return;
    }
    const bytes = typeof payload === "string" ? encoder.encode(payload).byteLength : payload.byteLength;
    if (bytes > MAX_WIRE_BYTES) { recordWire("AI", from, "receive", payload, "length"); return; }
    const message = decode(payload);
    recordWire("AI", from, "receive", payload, message ? undefined : "format");
    if (!message) return;
    if (message.type === "provider_hello") {
      const now = Date.now();
      const previous = this.advertisements.get(from);
      if (previous) {
        previous.seenAt = now;
        if (now - previous.processedAt < PROVIDER_HELLO_INTERVAL_MS) return;
      } else if (this.advertisements.size >= MAX_TRACKED_ADVERTISEMENTS) {
        let oldest: { peerId: string; seenAt: number } | undefined;
        for (const [peerId, state] of this.advertisements) {
          if (this.providers.has(peerId) || now - state.processedAt < PROVIDER_HELLO_INTERVAL_MS) continue;
          if (!oldest || state.seenAt < oldest.seenAt) oldest = { peerId, seenAt: state.seenAt };
        }
        // Keep active cooldowns even when many distinct peers send advertisements.
        if (!oldest) return;
        this.advertisements.delete(oldest.peerId);
      }
      const models = (message.models ?? []).filter(model => model.length <= 200 && !/[\x00-\x1f\x7f]/.test(model))
        .map(model => model.trim()).filter(Boolean);
      const normalizedModels = [...new Set(models)].sort().slice(0, 100);
      const services = [...new Set(helloServices(message).map(service => service.trim()).filter(Boolean))].sort();
      const rawJson = (() => {
        try { return JSON.parse(typeof payload === "string" ? payload : decoder.decode(payload)) as { modelInfo?: unknown }; }
        catch { return undefined; }
      })();
      const modelInfo = parseModelInfo(rawJson?.modelInfo, normalizedModels);
      const hasModelInfo = Object.keys(modelInfo).length > 0;
      const signature = JSON.stringify([normalizedModels, services, modelInfo]);
      if (previous) {
        previous.processedAt = now;
        if (previous.signature === signature && (this.providers.has(from) || !services.includes("chat"))) return;
      }
      this.advertisements.set(from, { signature, processedAt: now, seenAt: now });
      if (services.includes("chat")) {
        if (!this.providers.has(from) && this.providers.size >= MAX_PROVIDERS) {
          const oldest = [...this.providers.keys()].reduce((oldest, peerId) =>
            this.advertisements.get(peerId)!.seenAt < this.advertisements.get(oldest)!.seenAt ? peerId : oldest);
          this.providers.delete(oldest);
        }
        this.providers.set(from, hasModelInfo ? { peerId: from, models: normalizedModels, modelInfo } : { peerId: from, models: normalizedModels });
        this.notifyProviders();
      } else if (this.providers.delete(from)) {
        this.notifyProviders();
      }
      return;
    }
    const active = this.active;
    if (!active || active.peerId !== from || !("id" in message) || message.id !== active.id) return;
    if (message.type === "llm_response_chunk") {
      active.bytes += encoder.encode(message.delta).byteLength;
      active.chunks++;
      if (active.bytes > MAX_RESPONSE_BYTES || active.chunks > 2048 || (message.seq !== undefined && message.seq > 2048)) {
        this.consumer.rejectAll(unavailable());
        return;
      }
    } else if (message.type === "llm_response_done" && message.content !== undefined
      && encoder.encode(message.content).byteLength > MAX_RESPONSE_BYTES) {
      this.consumer.rejectAll(unavailable());
      return;
    }
    this.consumer.handleMessage(message);
  }
}
