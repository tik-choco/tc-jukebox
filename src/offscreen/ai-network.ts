import { ConsumerService, decode, encode, helloServices, MistaiError, selectProvider } from "@tik-choco/mistai";
import type { MistaiErrorCode, ProtocolMessage } from "@tik-choco/mistai";
import { checkDidHello, DID_HELLO_TYPE } from "@tik-choco/mistai/identity";
import { DELIVERY_RELIABLE, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED,
  EVENT_PEER_DISCONNECTED, EVENT_RAW, EVENT_ROOM_JOIN_FAILED, EVENT_ROOM_LEFT } from "@tik-choco/mistlib-web";
import { JUKEBOX_ROOM_ID } from "../core/constants";
import { AI_ROOM_DEFAULT_MODEL } from "../shared/ai-config";
import type { AiMessage, AiProvider } from "../shared/ai-config";
import { redactMistaiError } from "../shared/ai-errors";
import { sharedRooms } from "./host";
import type { NodeTransport, RoomManager } from "./host";
import type { RoomLease } from "@tik-choco/mistseed";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { recordRoomEvent, recordWire } from "./network-diagnostics";
import { createTopologyRefreshThrottle, isTopologyRefresh } from "./topology-refresh";
import { parseModelInfo } from "../shared/ai-song-response";
import { connectionRetryDelay, MAX_CONNECTION_RETRIES } from "../shared/connection-retry";

const MAX_WIRE_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 131_072;
const REQUEST_TIMEOUT_MS = 200_000;
const PROVIDER_HELLO_INTERVAL_MS = 5_000;
const PROVIDER_NOTIFY_DELAY_MS = 1_000;
const MAX_PROVIDERS = 32;
const MAX_TRACKED_ADVERTISEMENTS = 128;
const STABLE_CONNECTION_MS = 60_000;
/** Each failed AI room join doubles the wait, from 5 seconds up to 5 minutes. */
export const aiRetryDelay = (attempt: number): number => connectionRetryDelay(attempt, 5_000);
// mistai 0.11 ProtocolMessage has no exported runtime message-type registry.
const OTHER_LAYER_TYPES = new Set<string>([
  "consumer_hello", "llm_request", "raft_message", "tts_request", "tts_response", "stt_request", "stt_response",
  "voice_error", "oai_request", "oai_response", "oai_error",
] satisfies ProtocolMessage["type"][]);
const encoder = new TextEncoder();
function unavailable(code: MistaiErrorCode = "PROVIDER_NOT_FOUND"): MistaiError {
  return new MistaiError(code, "");
}

/** One consumer on the existing node. All messages remain scoped to its AI room. */
export class AiNetwork {
  private room = "";
  private joined = false;
  private generation = 0;
  private joinGeneration = 0;
  private retries = 0;
  private joinedAt?: number;
  private readonly providers = new Map<string, Omit<AiProvider, "models"> & { models?: string[] }>();
  private readonly advertisements = new Map<string, { signature: string; processedAt: number; seenAt: number }>();
  private readonly consumer: ConsumerService;
  private active?: { peerId: string; id: string; bytes: number; chunks: number };
  private announce?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setTimeout>;
  private providerNotification?: ReturnType<typeof setTimeout>;
  private lease?: RoomLease;
  private unsubscribe?: () => void;
  private readonly topologyRefresh = createTopologyRefreshThrottle(() => this.hello(),
    () => this.joined && this.node.isRoomJoined?.(this.room) === true);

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
    this.retries = 0;
    this.joinedAt = undefined;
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
    this.consumer.rejectAll(unavailable("PROVIDER_DISCONNECTED"));
    this.active = undefined;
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
    if (signal?.aborted) throw unavailable("UPSTREAM_REQUEST_FAILED");
    if (!this.joined || this.active || !Array.isArray(messages) || !messages.length || messages.length > 4
      || messages.some(message => !message || !["system", "user", "assistant"].includes(message.role)
        || typeof message.content !== "string" || message.content.length > 40_000)
      || (model !== undefined && (typeof model !== "string" || model.length > 200))
      || typeof reasoningEffort !== "string" || reasoningEffort.length > 32) throw unavailable();
    const requestedModel = model === AI_ROOM_DEFAULT_MODEL ? undefined : model || undefined;
    // A named model requires an exact advertisement. The auto selection can use
    // a legacy provider's default, while explicit empty lists have no models.
    const candidates = new Map([...this.providers].map(([peerId, provider]) =>
      [peerId, { models: provider.models, modelInfo: provider.modelInfo, services: ["chat"] }]));
    const selection = selectProvider(candidates, "chat", requestedModel, undefined, undefined, true);
    if (!selection) throw unavailable();
    const active = { peerId: selection.providerId, id: "", bytes: 0, chunks: 0 };
    this.active = active;
    // Keep an absolute deadline even while the provider is streaming chunks.
    const timer = setTimeout(() => this.consumer.rejectAll(unavailable("REQUEST_TIMEOUT")), REQUEST_TIMEOUT_MS);
    try {
      // ConsumerService sends once and has no failover. Preserve that policy for
      // every model, including metered models, and let mistai observe cancellation.
      return await this.consumer.request(selection.providerId, messages, { model: selection.model, reasoningEffort, signal });
    } catch (error) {
      if (signal?.aborted) throw unavailable("UPSTREAM_REQUEST_FAILED");
      throw redactMistaiError(error) ?? unavailable();
    } finally {
      clearTimeout(timer);
      if (this.active === active) {
        this.active = undefined;
        this.consumer.rejectAll(unavailable());
      }
    }
  }

  event(type: number, from: string, payload: unknown, room: string): void {
    if (!this.room || room !== this.room) return;
    if (type !== EVENT_RAW) recordRoomEvent("AI", type, from, payload);
    if (type === EVENT_ROOM_LEFT) this.topologyRefresh.reset();
    if (isTopologyRefresh(type, from, payload)) {
      if (this.node.isRoomJoined?.(this.room)) {
        if (this.joined) this.topologyRefresh.request();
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
      this.consumer.rejectAll(unavailable("PROVIDER_DISCONNECTED"));
      this.changed(this.room, [], "error");
      this.scheduleRetry(this.generation);
    } else if (type === EVENT_PEER_DISCONNECTED) {
      const removed = this.providers.delete(from);
      this.consumer.rejectByProvider(from, unavailable("PROVIDER_DISCONNECTED"));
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
      this.joinedAt = Date.now();
      networkDiagnostics.record("p2p", "info", () => ({ event: "joined", room: "AI" }));
      this.hello();
      if (this.joined) this.changed(room, this.providerList(), "online");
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
    this.topologyRefresh.reset();
    this.joinGeneration++;
    const lease = this.lease;
    this.lease = undefined;
    if (lease) networkDiagnostics.record("p2p", "info", () => ({ event: "leave", room: "AI" }));
    lease?.release();
  }

  private scheduleRetry(generation: number): void {
    if (this.joinedAt !== undefined && Date.now() - this.joinedAt >= STABLE_CONNECTION_MS) this.retries = 0;
    this.joinedAt = undefined;
    if (this.retry !== undefined || !this.room || this.retries >= MAX_CONNECTION_RETRIES) return;
    const delayMs = aiRetryDelay(this.retries++);
    networkDiagnostics.record("p2p", "info", () => ({ event: "retry", room: "AI", delayMs }));
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (generation === this.generation) void this.join(generation);
    }, delayMs);
  }

  private hello(to = ""): void {
    try { this.send(to, { v: 1, type: "consumer_hello" }); }
    catch {
      this.joined = false;
      this.releaseRoom();
      this.changed(this.room, this.providerList(), "error");
      this.scheduleRetry(this.generation);
    }
  }

  private send(to: string, message: ProtocolMessage): void {
    if (!this.joined) throw unavailable();
    const wire = encode(message);
    if (wire.byteLength > MAX_WIRE_BYTES) throw unavailable();
    recordWire("AI", to, "send", wire, undefined, message.type);
    this.node.sendMessage(to, wire, DELIVERY_RELIABLE, this.room);
  }

  private providerList(): AiProvider[] {
    return [...this.providers.values()].map(provider => ({ ...provider, models: provider.models ?? [] }));
  }

  private notifyProviders(): void {
    if (this.providerNotification) return;
    this.providerNotification = setTimeout(() => {
      this.providerNotification = undefined;
      this.changed(this.room, this.providerList(), this.joined ? "online" : "error");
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
    let diagnosticType: string | undefined = message?.type;
    if (!message && networkDiagnostics.enabled) {
      try {
        const envelope = JSON.parse(typeof payload === "string" ? payload : new TextDecoder().decode(payload));
        if (envelope && typeof envelope === "object" && !Array.isArray(envelope)) {
          diagnosticType = typeof envelope.type === "string" ? envelope.type : undefined;
          if (envelope.t === DID_HELLO_TYPE) {
            // Public receive-side validation includes wire size, required fields,
            // transport room/node binding, timestamp, DID and signature checks.
            const diagnosticGeneration = networkDiagnostics.generation;
            void checkDidHello(payload, { room: this.room, fromNode: from, now: Date.now() }).then(result => {
              if (diagnosticGeneration !== networkDiagnostics.generation) return;
              recordWire("AI", from, "receive", payload, result.ok ? undefined : "format", DID_HELLO_TYPE,
                { ignored: result.ok });
            });
            return;
          }
        }
      } catch { /* The wire recorder retains the format rejection. */ }
    }
    const ignored = message !== null && OTHER_LAYER_TYPES.has(message.type);
    recordWire("AI", from, "receive", payload, message ? undefined : "format", diagnosticType,
      { ignored, code: message?.type === "llm_error" ? message.code : undefined });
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
      const normalizedModels = message.models === undefined ? undefined : [...new Set(models)].sort().slice(0, 100);
      const services = [...new Set(helloServices(message).map(service => service.trim()).filter(Boolean))].sort();
      const modelInfo = parseModelInfo(message.modelInfo, normalizedModels ?? []);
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
        this.consumer.rejectAll(unavailable("UPSTREAM_BAD_RESPONSE"));
        return;
      }
    } else if (message.type === "llm_response_done" && message.content !== undefined
      && encoder.encode(message.content).byteLength > MAX_RESPONSE_BYTES) {
      this.consumer.rejectAll(unavailable("UPSTREAM_BAD_RESPONSE"));
      return;
    }
    this.consumer.handleMessage(message);
  }
}
