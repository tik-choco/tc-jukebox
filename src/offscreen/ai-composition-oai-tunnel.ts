import {
  base64ToBytes,
  chunkBase64,
  decode,
  DELIVERY_RELIABLE,
  encode,
  EVENT_PEER_CONNECTED,
  EVENT_PEER_DISCONNECTED,
  EVENT_RAW,
  helloServices,
  MAX_OAI_BASE64_CHARS,
  MistaiError,
  OAI_CHUNK_SIZE,
  OAI_PROVIDER_WAIT_TIMEOUT_MS,
  OAI_TUNNEL_SERVICE,
  randomId,
  selectProvider,
  utf8ToBase64,
} from "@tik-choco/mistai";
import type { MistNodeLike, OaiErrorMsg, OaiRequestMsg, OaiResponseMsg, ProviderHelloMsg } from "@tik-choco/mistai";
import { createSharedMistaiNode } from "@tik-choco/mistseed";
import type { AiModelInfo } from "../shared/ai-config";
import { parseModelInfo } from "../shared/ai-song-response";

export { OAI_CHUNK_SIZE, MAX_OAI_BASE64_CHARS, OAI_PROVIDER_WAIT_TIMEOUT_MS };
export const MAX_OAI_SEQ = Math.floor(MAX_OAI_BASE64_CHARS / OAI_CHUNK_SIZE);
export const MAX_WIRE_BYTES = 65_536;
export const MAX_OAI_PROVIDERS = 32;
export const OAI_DISCOVERY_SETTLE_MS = 500;
export const HELLO_RESOLICIT_INTERVAL_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;
const SAFE_ERROR_CODE = /^[a-z0-9_-]{1,64}$/i;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface RoomOaiModelCatalog {
  models: string[];
  modelInfo: Record<string, AiModelInfo>;
  hasExplicitModels: boolean;
}

export interface CompositionOaiRequest {
  path: string;
  method: "GET" | "POST" | "DELETE";
  contentType: string;
  body?: string;
  providerId?: string;
  model?: string;
  responseType?: "text" | "bytes";
  timeoutMs?: number;
}

export interface CompositionOaiResponse {
  status: number;
  body: string;
  bytes?: Uint8Array;
  contentType?: string;
  providerId?: string;
}

export interface CompositionOaiTunnelOptions {
  createNode?: (nodeId: string) => MistNodeLike;
  providerWaitMs?: number;
  discoverySettleMs?: number;
  requestTimeoutMs?: number;
}

interface ProviderRecord {
  peerId: string;
  services: readonly string[];
  models?: string[];
  modelInfo: Record<string, AiModelInfo>;
  seenAt: number;
}

interface ProviderWaiter {
  match: (providers: Map<string, ProviderRecord>) => ProviderRecord | undefined;
  resolve: (provider: ProviderRecord) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

interface PendingRequest {
  providerId: string;
  responseType: "text" | "bytes";
  parts: Map<number, string>;
  lastSeq: number | null;
  totalChars: number;
  status: number;
  contentType: string;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort: () => void;
  resolve: (response: CompositionOaiResponse) => void;
  reject: (error: Error) => void;
}

interface Session {
  roomId: string;
  node: MistNodeLike;
  ready: boolean;
  destroyed: boolean;
  lastHelloAt: number;
  providers: Map<string, ProviderRecord>;
  waiters: Set<ProviderWaiter>;
}

interface JoiningEntry {
  roomId: string;
  generation: number;
  session: Session;
  promise: Promise<Session>;
}

function disconnectedError(): MistaiError {
  return new MistaiError("PROVIDER_DISCONNECTED", "");
}

function abortError(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error("作曲をキャンセルしました。");
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

function coerceWirePayload(payload: unknown): Uint8Array | string | null {
  if (typeof payload === "string") {
    return payload.length <= MAX_WIRE_BYTES && encoder.encode(payload).byteLength <= MAX_WIRE_BYTES ? payload : null;
  }
  if (payload instanceof Uint8Array) return payload.byteLength <= MAX_WIRE_BYTES ? payload : null;
  if (payload instanceof ArrayBuffer) return payload.byteLength <= MAX_WIRE_BYTES ? new Uint8Array(payload) : null;
  if (ArrayBuffer.isView(payload)) {
    return payload.byteLength <= MAX_WIRE_BYTES ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength) : null;
  }
  return null;
}

function extractModelInfo(payload: Uint8Array | string, allowedModels?: readonly string[]): Record<string, AiModelInfo> {
  try {
    const raw = JSON.parse(typeof payload === "string" ? payload : decoder.decode(payload)) as { modelInfo?: unknown } | null;
    return parseModelInfo(raw?.modelInfo, allowedModels);
  } catch {
    return {};
  }
}

function extractModelFromJson(body?: string): string | undefined {
  if (!body) return;
  try {
    const parsed = JSON.parse(body) as { model?: unknown } | null;
    if (parsed && typeof parsed === "object" && typeof parsed.model === "string") {
      return parsed.model.trim() || undefined;
    }
  } catch { /* ignore non-JSON bodies */ }
}

/** Handles both concatenated base64 chunks (mistl) and independently padded chunks. */
function decodeChunkedBase64(chunks: string[]): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  const separate = chunks.length > 1 && chunks.slice(0, -1).some(part => part.includes("="));
  const groups = separate ? chunks.filter(Boolean) : [chunks.join("")].filter(Boolean);
  if (groups.length === 0) return new Uint8Array(0);
  const decoded: Uint8Array[] = [];
  let totalLength = 0;
  for (const part of groups) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(part) || part.length % 4 === 1) {
      throw new MistaiError("UPSTREAM_BAD_RESPONSE", "");
    }
    try {
      const bytes = base64ToBytes(part);
      decoded.push(bytes);
      totalLength += bytes.byteLength;
    } catch {
      throw new MistaiError("UPSTREAM_BAD_RESPONSE", "");
    }
  }
  if (decoded.length === 1) return decoded[0];
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of decoded) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function pickCompatibleProvider(providers: Map<string, ProviderRecord>, model?: string): ProviderRecord | undefined {
  // Exclude peers that explicitly advertise an incompatible models list (including an empty one) so
  // waitForMatchingProvider keeps waiting. Only `undefined` means "list unknown", as in mistai's selectProvider.
  const compatible = model
    ? new Map([...providers].filter(([, info]) =>
      info.services.includes(OAI_TUNNEL_SERVICE) && (info.models === undefined || info.models.includes(model))))
    : providers;
  const selection = selectProvider(compatible, OAI_TUNNEL_SERVICE, model);
  return selection ? providers.get(selection.providerId) : undefined;
}

/**
 * Composition OAI tunnel client built on `@tik-choco/mistseed` (`createSharedMistaiNode`)
 * and `@tik-choco/mistai`'s wire codec/constants. Adds the `mistl` `/music` extensions not
 * yet present in `OaiTunnelClient` (binary `Uint8Array` responses, `DELETE`, `modelInfo`,
 * model-aware peer selection, and `providerId` pinning).
 */
export function createCompositionOaiTunnel(options: CompositionOaiTunnelOptions = {}) {
  const createNode = options.createNode ?? ((nodeId: string) => createSharedMistaiNode(nodeId));
  const providerWaitMs = options.providerWaitMs ?? OAI_PROVIDER_WAIT_TIMEOUT_MS;
  const discoverySettleMs = options.discoverySettleMs ?? OAI_DISCOVERY_SETTLE_MS;
  const defaultTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  let sessionGeneration = 0;
  let activeSession: Session | null = null;
  let joining: JoiningEntry | null = null;
  const pending = new Map<string, PendingRequest>();
  const settleCancelers = new Set<() => void>();
  const joinRejectors = new Set<(error: Error) => void>();

  function rejectPending(filter: (entry: PendingRequest) => boolean, error: Error): void {
    for (const [id, entry] of [...pending.entries()]) {
      if (!filter(entry)) continue;
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.cleanupAbort();
      entry.reject(error);
    }
  }

  function failEntry(id: string, entry: PendingRequest, error: Error): void {
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.cleanupAbort();
    entry.reject(error);
  }

  function teardownSession(session: Session | null | undefined, error: Error): void {
    if (!session || session.destroyed) return;
    session.destroyed = true;
    session.ready = false;
    for (const waiter of [...session.waiters]) {
      session.waiters.delete(waiter);
      waiter.cleanup();
      waiter.reject(error);
    }
    session.providers.clear();
    try { session.node.leaveRoom(); } catch { /* node may already be disabled */ }
    if (activeSession === session) activeSession = null;
    rejectPending(() => true, error);
  }

  function sendHello(session: Session, to: string | null = null): void {
    if (session.destroyed || !session.ready) return;
    try {
      session.node.sendMessage(to, encode({ v: 1, type: "consumer_hello" }), DELIVERY_RELIABLE, session.roomId);
      if (to === null) session.lastHelloAt = Date.now();
    } catch { /* wait for peer reconnect or retry */ }
  }

  function solicitIfStale(session: Session): void {
    if (Date.now() - session.lastHelloAt >= HELLO_RESOLICIT_INTERVAL_MS) sendHello(session);
  }

  function resolveWaiters(session: Session): void {
    for (const waiter of [...session.waiters]) {
      const matched = waiter.match(session.providers);
      if (!matched) continue;
      session.waiters.delete(waiter);
      waiter.cleanup();
      waiter.resolve(matched);
    }
  }

  function upsertProvider(session: Session, from: string, msg: ProviderHelloMsg, rawPayload: Uint8Array | string): void {
    const services = [...new Set(helloServices(msg).map(s => s.trim()).filter(s => s.length > 0 && s.length <= 128))].slice(0, 32);
    if (!services.includes(OAI_TUNNEL_SERVICE)) {
      session.providers.delete(from);
      return;
    }
    const models = msg.models
      ? [...new Set(msg.models.map(m => m.trim()).filter(m => m.length > 0 && m.length <= 200 && !/[\x00-\x1f\x7f]/.test(m)))].slice(0, 256)
      : undefined;
    const modelInfo = extractModelInfo(rawPayload, models);
    if (!session.providers.has(from) && session.providers.size >= MAX_OAI_PROVIDERS) {
      const oldest = [...session.providers.entries()].reduce((a, b) => (a[1].seenAt < b[1].seenAt ? a : b));
      session.providers.delete(oldest[0]);
    }
    session.providers.set(from, { peerId: from, services, models, modelInfo, seenAt: Date.now() });
    resolveWaiters(session);
  }

  function handleOaiError(from: string, msg: OaiErrorMsg): void {
    const entry = pending.get(msg.id);
    if (!entry || entry.providerId !== from) return;
    const code = typeof msg.code === "string" && SAFE_ERROR_CODE.test(msg.code) ? msg.code : undefined;
    failEntry(msg.id, entry, new MistaiError("REMOTE_ERROR", "", code ? { code } : undefined));
  }

  function handleOaiResponse(from: string, msg: OaiResponseMsg): void {
    const entry = pending.get(msg.id);
    if (!entry || entry.providerId !== from) return;
    if (!Number.isInteger(msg.seq) || msg.seq < 0 || msg.seq > MAX_OAI_SEQ || msg.data.length > OAI_CHUNK_SIZE) {
      failEntry(msg.id, entry, new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
      return;
    }
    if (msg.status !== undefined && (!Number.isInteger(msg.status) || msg.status < 0 || msg.status > 999)) {
      failEntry(msg.id, entry, new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
      return;
    }
    if (msg.contentType !== undefined && msg.contentType.length > 256) {
      failEntry(msg.id, entry, new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
      return;
    }
    if (entry.parts.has(msg.seq)) return;
    if (entry.lastSeq !== null && (msg.seq > entry.lastSeq || (msg.last && msg.seq !== entry.lastSeq))) {
      failEntry(msg.id, entry, new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
      return;
    }
    if (msg.last) {
      for (const existingSeq of entry.parts.keys()) {
        if (existingSeq > msg.seq) {
          failEntry(msg.id, entry, new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
          return;
        }
      }
      entry.lastSeq = msg.seq;
    }
    if (msg.seq === 0) {
      entry.status = msg.status ?? 200;
      entry.contentType = msg.contentType ?? "application/octet-stream";
    }
    entry.totalChars += msg.data.length;
    if (entry.totalChars > MAX_OAI_BASE64_CHARS) {
      failEntry(msg.id, entry, new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
      return;
    }
    entry.parts.set(msg.seq, msg.data);
    if (entry.lastSeq === null || entry.parts.size !== entry.lastSeq + 1) return;

    const chunks: string[] = [];
    for (let i = 0; i <= entry.lastSeq; i++) {
      const part = entry.parts.get(i);
      if (part === undefined) {
        failEntry(msg.id, entry, new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
        return;
      }
      chunks.push(part);
    }
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    entry.cleanupAbort();
    try {
      const bytes = decodeChunkedBase64(chunks);
      entry.resolve({
        status: entry.status,
        contentType: entry.contentType,
        bytes,
        body: entry.responseType === "bytes" ? "" : decoder.decode(bytes),
        providerId: entry.providerId,
      });
    } catch (error) {
      entry.reject(error instanceof Error ? error : new MistaiError("UPSTREAM_BAD_RESPONSE", ""));
    }
  }

  function handleNodeEvent(session: Session, type: number, fromId: string, payload: unknown): void {
    if (session.destroyed) return;
    if (type === EVENT_PEER_CONNECTED) {
      if (fromId) sendHello(session, fromId);
      return;
    }
    if (type === EVENT_PEER_DISCONNECTED) {
      session.providers.delete(fromId);
      rejectPending(entry => entry.providerId === fromId, disconnectedError());
      return;
    }
    if (type !== EVENT_RAW || !fromId || fromId.length > 200) return;
    const wire = coerceWirePayload(payload);
    if (wire === null) return;
    const msg = decode(wire);
    if (!msg) return;
    if (msg.type === "provider_hello") upsertProvider(session, fromId, msg, wire);
    else if (msg.type === "oai_error") handleOaiError(fromId, msg);
    else if (msg.type === "oai_response") handleOaiResponse(fromId, msg);
  }

  async function ensureSession(roomId: string, signal?: AbortSignal): Promise<Session> {
    const trimmed = roomId.trim();
    if (!trimmed || trimmed.length > 128) throw new MistaiError("NO_ROOM_ID", "");
    signal?.throwIfAborted();
    if (activeSession?.roomId === trimmed && activeSession.ready && !activeSession.destroyed) {
      return activeSession;
    }
    if (activeSession) teardownSession(activeSession, disconnectedError());
    if (joining && joining.roomId !== trimmed) {
      sessionGeneration++;
      teardownSession(joining.session, disconnectedError());
      joining = null;
    }
    if (!joining) {
      const generation = ++sessionGeneration;
      const session: Session = {
        roomId: trimmed,
        node: createNode(randomId()),
        ready: false,
        destroyed: false,
        lastHelloAt: 0,
        providers: new Map(),
        waiters: new Set(),
      };
      const entry: JoiningEntry = {
        roomId: trimmed,
        generation,
        session,
        promise: Promise.resolve(session),
      };
      entry.promise = (async () => {
        try {
          await session.node.init();
          if (session.destroyed || generation !== sessionGeneration) throw disconnectedError();
          session.node.onEvent((type, fromId, payload, eventRoomId) => {
            if (eventRoomId === undefined || eventRoomId === trimmed) handleNodeEvent(session, type, fromId, payload);
          });
          await session.node.joinRoom(trimmed);
          if (session.destroyed || generation !== sessionGeneration) throw disconnectedError();
          session.ready = true;
          activeSession = session;
          sendHello(session);
          return session;
        } catch (error) {
          teardownSession(session, disconnectedError());
          throw error instanceof MistaiError ? error : new MistaiError("JOIN_FAILED", "");
        } finally {
          if (joining === entry) joining = null;
        }
      })();
      void entry.promise.catch(() => {});
      joining = entry;
    }
    let rejectJoin: ((error: Error) => void) | undefined;
    const abortedOnDisconnect = new Promise<never>((_, reject) => {
      rejectJoin = reject;
      joinRejectors.add(reject);
    });
    try {
      return await raceAbort(Promise.race([joining.promise, abortedOnDisconnect]), signal);
    } finally {
      if (rejectJoin) joinRejectors.delete(rejectJoin);
    }
  }

  function waitForMatchingProvider(
    session: Session,
    match: (providers: Map<string, ProviderRecord>) => ProviderRecord | undefined,
    signal?: AbortSignal,
  ): Promise<ProviderRecord> {
    const existing = match(session.providers);
    if (existing) return Promise.resolve(existing);
    if (signal?.aborted) return Promise.reject(abortError(signal));
    solicitIfStale(session);
    return new Promise<ProviderRecord>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        session.waiters.delete(waiter);
      };
      const onAbort = () => { cleanup(); reject(abortError(signal)); };
      const timer = setTimeout(() => { cleanup(); reject(new MistaiError("PROVIDER_NOT_FOUND", "")); }, providerWaitMs);
      const waiter: ProviderWaiter = {
        match,
        resolve: provider => { cleanup(); resolve(provider); },
        reject: error => { cleanup(); reject(error); },
        cleanup,
      };
      session.waiters.add(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function settleDiscovery(signal?: AbortSignal): Promise<void> {
    if (discoverySettleMs <= 0) return Promise.resolve();
    if (signal?.aborted) return Promise.reject(abortError(signal));
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        settleCancelers.delete(onDisconnect);
      };
      const onAbort = () => { cleanup(); reject(abortError(signal)); };
      const onDisconnect = () => { cleanup(); reject(disconnectedError()); };
      const timer = setTimeout(() => { cleanup(); resolve(); }, discoverySettleMs);
      settleCancelers.add(onDisconnect);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async function resolveProvider(
    roomId: string,
    model?: string,
    signal?: AbortSignal,
  ): Promise<{ providerId: string; modelInfo?: AiModelInfo }> {
    const session = await ensureSession(roomId, signal);
    const trimmed = model?.trim() || undefined;
    const provider = await waitForMatchingProvider(session, providers => pickCompatibleProvider(providers, trimmed), signal);
    return {
      providerId: provider.peerId,
      modelInfo: trimmed ? provider.modelInfo[trimmed] : undefined,
    };
  }

  async function discover(roomId: string, signal?: AbortSignal): Promise<RoomOaiModelCatalog> {
    const session = await ensureSession(roomId, signal);
    solicitIfStale(session);
    if (session.providers.size === 0) {
      await waitForMatchingProvider(session, providers => pickCompatibleProvider(providers), signal);
    }
    await settleDiscovery(signal);
    const ordered = [...session.providers.values()].sort((a, b) => a.peerId.localeCompare(b.peerId));
    const modelSet = new Set<string>();
    const modelInfo: Record<string, AiModelInfo> = {};
    let hasExplicitModels = false;
    for (const provider of ordered) {
      if (provider.models && provider.models.length > 0) hasExplicitModels = true;
      for (const model of provider.models ?? []) modelSet.add(model);
      for (const [model, info] of Object.entries(provider.modelInfo)) {
        const existing = modelInfo[model] ?? {};
        const kind = existing.kind ?? info.kind;
        const metered = existing.metered || info.metered ? true : undefined;
        if (kind || metered) modelInfo[model] = { ...(kind ? { kind } : {}), ...(metered ? { metered } : {}) };
      }
    }
    return { models: [...modelSet].sort(), modelInfo, hasExplicitModels };
  }

  async function request(roomId: string, req: CompositionOaiRequest, signal?: AbortSignal): Promise<CompositionOaiResponse> {
    const session = await ensureSession(roomId, signal);
    let providerId = req.providerId;
    if (providerId) {
      if (!session.providers.has(providerId)) throw disconnectedError();
    } else {
      const targetModel = req.model?.trim() || extractModelFromJson(req.body);
      const provider = await waitForMatchingProvider(session, providers => pickCompatibleProvider(providers, targetModel), signal);
      providerId = provider.peerId;
    }

    const id = randomId();
    const parts = chunkBase64(utf8ToBase64(req.body ?? ""), OAI_CHUNK_SIZE);
    const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
    const responseType = req.responseType ?? "text";

    return new Promise<CompositionOaiResponse>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError(signal));
        return;
      }
      const onAbort = () => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        reject(abortError(signal));
      };
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        signal?.removeEventListener("abort", onAbort);
        reject(new MistaiError("REQUEST_TIMEOUT", ""));
      }, timeoutMs);
      const entry: PendingRequest = {
        providerId,
        responseType,
        parts: new Map(),
        lastSeq: null,
        totalChars: 0,
        status: 0,
        contentType: "",
        timer,
        cleanupAbort: () => signal?.removeEventListener("abort", onAbort),
        resolve,
        reject,
      };
      pending.set(id, entry);
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        for (let index = 0; index < parts.length; index++) {
          const msg: OaiRequestMsg = {
            v: 1,
            type: "oai_request",
            id,
            seq: index,
            last: index === parts.length - 1,
            data: parts[index],
            ...(index === 0 ? { path: req.path, method: req.method, contentType: req.contentType } : {}),
          };
          session.node.sendMessage(providerId, encode(msg), DELIVERY_RELIABLE, session.roomId);
        }
      } catch {
        failEntry(id, entry, disconnectedError());
      }
    });
  }

  function disconnect(): void {
    sessionGeneration++;
    for (const rejectJoin of [...joinRejectors]) rejectJoin(disconnectedError());
    joinRejectors.clear();
    for (const cancelSettle of [...settleCancelers]) cancelSettle();
    settleCancelers.clear();
    if (joining) {
      teardownSession(joining.session, disconnectedError());
      joining = null;
    }
    teardownSession(activeSession, disconnectedError());
    rejectPending(() => true, disconnectedError());
  }

  return { request, discover, resolveProvider, disconnect };
}
