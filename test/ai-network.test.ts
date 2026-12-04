import { acquireExtraRoom } from "@tik-choco/mistseed";
import { ConsumerService } from "@tik-choco/mistai";
import { createDidHello, createDidIdentity, DID_HELLO_TYPE, nodeIdForDid } from "@tik-choco/mistai/identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_AOI_ENTERED, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW,
  EVENT_NEIGHBORS, EVENT_ROOM_LEFT } from "@tik-choco/mistlib-web";
import { JUKEBOX_ROOM_ID } from "../src/core/constants";
import { AiNetwork } from "../src/offscreen/ai-network";
import { OffscreenHost } from "../src/offscreen/host";
import { deadline } from "../src/offscreen/host";
import type { RoomManager } from "../src/offscreen/host";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import type { PublishMessage } from "../src/shared/messages";
import { networkDiagnostics } from "../src/shared/network-diagnostics";

const room = "dummy-ai-room";
const messages = [{ role: "user" as const, content: "ダミー曲のタグ" }];
const wire = (data: object) => JSON.stringify({ v: 1, ...data });
const wireBytes = (data: object) => new TextEncoder().encode(wire(data));
const parseSent = (payload: string | Uint8Array) => JSON.parse(typeof payload === "string" ? payload : new TextDecoder().decode(payload));

function fakeNode() {
  const subscribers = new Map<string, Set<RoomEventHandler>>();
  const node = {
    init: vi.fn(async () => {}), joinRoom: vi.fn(), joinRoomAsync: vi.fn(async (_roomId: string) => {}), leaveRoom: vi.fn(),
    sendMessage: vi.fn(), updatePosition: vi.fn(), isRoomJoined: vi.fn(() => false),
  };
  const leasedNode = { ...node, joinRoomAsync: (roomId: string) => deadline(node.joinRoomAsync(roomId), 30_000) };
  const rooms: RoomManager = {
    ensureReady: () => node.init(),
    acquire: roomId => acquireExtraRoom(leasedNode, roomId),
    subscribe: (roomId, handler) => {
      const handlers = subscribers.get(roomId) ?? new Set<RoomEventHandler>();
      subscribers.set(roomId, handlers);
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
  };
  const emit = (type: number, from = "dummy-peer", payload: unknown = "", roomId = room) => {
    if (roomId) for (const handler of subscribers.get(roomId) ?? []) handler(type, from, payload);
    else if ([2, 3, 4, 5, 6, 8, 9].includes(type)) {
      for (const handlers of subscribers.values()) for (const handler of handlers) handler(4, "", null);
    }
  };
  return { node, rooms, emit };
}

afterEach(() => {
  networkDiagnostics.setEnabled(false);
  vi.useRealTimers();
});

describe("AI Network consumer", () => {
  it("topology refresh の hello は即時と 5 秒ごとの trailing にまとめ、個別 hello と announce は遅らせない", async () => {
    vi.useFakeTimers();
    networkDiagnostics.setEnabled(true);
    const { node, rooms, emit } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    expect(node.sendMessage).toHaveBeenCalledExactlyOnceWith("", wireBytes({ type: "consumer_hello" }), 0, room);
    node.isRoomJoined.mockReturnValue(true);
    node.sendMessage.mockClear();
    await vi.advanceTimersByTimeAsync(58_000);
    const refresh = () => emit(EVENT_NEIGHBORS, "", null);
    refresh();
    refresh();
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    expect(networkDiagnostics.snapshot().at(-1)?.details.messageType).toBe("consumer_hello");
    expect(networkDiagnostics.snapshot().some(entry => entry.details.kind === "refresh" && entry.details.room === "AI")).toBe(true);
    emit(EVENT_PEER_CONNECTED);
    expect(node.sendMessage.mock.calls.map(([to]) => to)).toEqual(["", "dummy-peer"]);
    vi.advanceTimersByTime(1_000);
    refresh();
    vi.advanceTimersByTime(1_000);
    expect(node.sendMessage.mock.calls.map(([to]) => to)).toEqual(["", "dummy-peer", ""]);
    vi.advanceTimersByTime(2_999);
    refresh();
    expect(node.sendMessage).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1);
    expect(node.sendMessage).toHaveBeenCalledTimes(4);
    refresh();
    vi.advanceTimersByTime(4_999);
    expect(node.sendMessage).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(1);
    expect(node.sendMessage).toHaveBeenCalledTimes(5);
    vi.advanceTimersByTime(5_000);
    expect(node.sendMessage).toHaveBeenCalledTimes(5);
    expect(node.sendMessage.mock.calls.every(([, payload]) => parseSent(payload).type === "consumer_hello")).toBe(true);
    ai.disconnect();
  });

  it.each(["disconnect", "room switch", "room left"])("保留中の refresh hello を %s で解除する", async action => {
    vi.useFakeTimers();
    const { node, rooms, emit } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    node.isRoomJoined.mockReturnValue(true);
    const timers = vi.getTimerCount();
    emit(EVENT_NEIGHBORS, "", null);
    vi.advanceTimersByTime(1_000);
    emit(EVENT_NEIGHBORS, "", null);
    expect(vi.getTimerCount()).toBe(timers + 1);
    node.sendMessage.mockClear();
    if (action === "disconnect") ai.disconnect();
    else if (action === "room switch") {
      await ai.setRoom("next-dummy-room");
      expect(node.sendMessage).toHaveBeenCalledExactlyOnceWith("", wireBytes({ type: "consumer_hello" }), 0, "next-dummy-room");
      emit(EVENT_NEIGHBORS, "", null, "next-dummy-room");
      expect(node.sendMessage).toHaveBeenCalledTimes(2);
    } else emit(EVENT_ROOM_LEFT, "", null);
    expect(vi.getTimerCount()).toBe(action === "disconnect" ? 0 : timers);
    node.sendMessage.mockClear();
    vi.advanceTimersByTime(5_000);
    expect(node.sendMessage).not.toHaveBeenCalled();
    ai.disconnect();
  });

  it.each([EVENT_ALL_CONNECTIONS_LOST, EVENT_NEIGHBORS])("全切断（event %s）で refresh の保留を破棄し再参加時にリセットする", async type => {
    vi.useFakeTimers();
    const { node, rooms, emit } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    node.isRoomJoined.mockReturnValue(true);
    emit(EVENT_NEIGHBORS, "", null);
    vi.advanceTimersByTime(1_000);
    emit(EVENT_NEIGHBORS, "", null);
    node.sendMessage.mockClear();
    node.isRoomJoined.mockReturnValue(false);
    emit(type, "", null);
    expect(changed).toHaveBeenLastCalledWith(room, [], "error");
    expect(vi.getTimerCount()).toBe(2); // announce and retry
    await vi.advanceTimersByTimeAsync(4_000);
    expect(node.sendMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    node.isRoomJoined.mockReturnValue(true);
    emit(EVENT_NEIGHBORS, "", null);
    expect(node.sendMessage).toHaveBeenCalledTimes(2);
    ai.disconnect();
  });

  it("AI ルームの切断が続くと再参加の間隔を 5 秒から 5 分まで延ばし、安定した接続の後に戻す", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(1);
    const delays = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000];
    for (const [index, delay] of delays.entries()) {
      emit(EVENT_ALL_CONNECTIONS_LOST);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(node.joinRoomAsync).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(node.joinRoomAsync).toHaveBeenCalledTimes(index + 2);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    emit(EVENT_ALL_CONNECTIONS_LOST);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(delays.length + 2);
    ai.disconnect();
  });

  it("leaves an unavailable AI room after ten retries", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    node.joinRoomAsync.mockRejectedValue(new Error("no signaling relay available"));
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(11);
    expect(changed).toHaveBeenLastCalledWith(room, [], "error");
    ai.disconnect();
  });

  it("trailing の時点でルームに未参加なら refresh hello を送らない", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    node.isRoomJoined.mockReturnValue(true);
    emit(EVENT_NEIGHBORS, "", null);
    emit(EVENT_NEIGHBORS, "", null);
    node.sendMessage.mockClear();
    node.isRoomJoined.mockReturnValue(false);
    vi.advanceTimersByTime(5_000);
    expect(node.sendMessage).not.toHaveBeenCalled();
    node.isRoomJoined.mockReturnValue(true);
    emit(EVENT_NEIGHBORS, "", null);
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    ai.disconnect();
  });

  it("mistai に AbortSignal を渡し要求失敗でも一度だけ呼び出す", async () => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model"] }), room);
    const controller = new AbortController();
    const request = vi.spyOn(ConsumerService.prototype, "request").mockRejectedValue(new Error("dummy failure"));
    try {
      await expect(ai.request(messages, "dummy-model", controller.signal)).rejects.toThrow();
      expect(request).toHaveBeenCalledExactlyOnceWith("dummy-peer", messages,
        { model: "dummy-model", reasoningEffort: "none", signal: controller.signal });
    } finally {
      request.mockRestore();
      ai.disconnect();
    }
  });

  it("ConsumerService のリクエストを送信し、順序付き chunk と done を結合する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    await Promise.resolve();
    expect(node.sendMessage).toHaveBeenCalledWith("", wireBytes({ type: "consumer_hello" }), 0, room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model"], services: ["chat"] }), room);
    const response = ai.request(messages, "dummy-model");
    const request = parseSent(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
    expect(request).toMatchObject({ type: "llm_request", model: "dummy-model", reasoning_effort: "none", messages });
    ai.event(EVENT_RAW, "other-peer", wire({ type: "llm_response_done", id: request.id, content: "untrusted" }), room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_chunk", id: request.id, delta: "後半", seq: 1 }), room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_chunk", id: request.id, delta: "前半", seq: 0 }), room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_done", id: request.id }), room);
    await expect(response).resolves.toBe("前半後半");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenLastCalledWith(room, [{ peerId: "dummy-peer", models: ["dummy-model"] }], "online");
    ai.disconnect();
  });

  it("テキスト AI の診断に送信バイト数と受信拒否理由を記録する", async () => {
    networkDiagnostics.setEnabled(true);
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model"] }), room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ v: 2, type: "provider_hello" }), room);
    ai.event(EVENT_RAW, "dummy-peer", "not JSON", room);
    ai.event(EVENT_RAW, "dummy-peer", new Uint8Array(65_537), room);
    const response = ai.request(messages, "dummy-model");
    const payload = node.sendMessage.mock.calls.at(-1)![1] as Uint8Array;
    const request = parseSent(payload);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_done", id: request.id, content: "done" }), room);
    await expect(response).resolves.toBe("done");
    const details = networkDiagnostics.snapshot().map(entry => entry.details);
    expect(details).toEqual(expect.arrayContaining([
      expect.objectContaining({ direction: "send", messageType: "llm_request", bytes: payload.byteLength }),
      expect.objectContaining({ direction: "receive", reason: "version" }),
      expect.objectContaining({ direction: "receive", reason: "format" }),
      expect.objectContaining({ direction: "receive", reason: "length", bytes: 65_537 }),
    ]));
    expect(JSON.stringify(details)).not.toContain(messages[0].content);
    ai.disconnect();
  });

  it.each([
    ["model_not_found", "model_not_found"], ["unsupported_service", "unsupported_service"],
    ["request_rejected", "request_rejected"], ["UPSTREAM_HTTP_ERROR", "UPSTREAM_HTTP_ERROR"],
    ["private_error_text", "other"], ["private error text", "other"], ["x".repeat(49), "other"],
  ])("llm_error の既知のコードだけを診断に記録する (%s)", async (code, expected) => {
      networkDiagnostics.setEnabled(true);
      const { node, rooms } = fakeNode();
      const ai = new AiNetwork(node, vi.fn(), rooms);
      await ai.setRoom(room);
      ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
      const response = ai.request(messages);
      const rejection = expect(response).rejects.toMatchObject({ name: "MistaiError", message: "" });
      const request = parseSent(node.sendMessage.mock.calls.at(-1)![1]);
      ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_error", id: request.id, code,
        message: "private-key private-prompt private-song" }), room);
      await rejection;
      const entry = networkDiagnostics.snapshot().find(entry => entry.details.messageType === "llm_error")!;
      expect(entry.details.code).toBe(expected);
      expect(entry.details.peer).toMatch(/^[0-9a-f]{8}$/);
      const serialized = JSON.stringify(networkDiagnostics.snapshot());
      for (const secret of ["private-key", "private-prompt", "private-song", "private_error_text", "private error text", "dummy-peer", request.id]) {
        expect(serialized).not.toContain(secret);
      }
      ai.disconnect();
    });

  it("decode 失敗時も既知の type を記録し、未知の type は unknown にする", async () => {
    networkDiagnostics.setEnabled(true);
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    for (const type of ["future_message", "llm_error", "private type text", "Uppercase", "mistl-did-hello-v1", "x".repeat(49), 42]) {
      ai.event(EVENT_RAW, "dummy-peer", wire({ type }), room);
    }
    ai.event(EVENT_RAW, "dummy-peer", wire({ t: "private_unknown_t" }), room);
    const entries = networkDiagnostics.snapshot().filter(entry => entry.details.direction === "receive");
    expect(entries.map(entry => entry.details.messageType)).toEqual([
      "unknown", "llm_error", "unknown", "unknown", DID_HELLO_TYPE, "unknown", "unknown", "unknown",
    ]);
    expect(entries.every(entry => entry.level === "warn" && entry.details.event === "rejected" && entry.details.reason === "format")).toBe(true);
    expect(JSON.stringify(entries)).not.toContain("private type text");
    expect(JSON.stringify(entries)).not.toContain("private_unknown_t");
    expect(JSON.stringify(entries)).not.toContain("future_message");
    ai.disconnect();
  });

  it("別の mistai 層の既知メッセージを info ignored にし、不正な OAI は拒否する", async () => {
    networkDiagnostics.setEnabled(true);
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    for (const payload of [
      wire({ type: "oai_response", id: "private-job", seq: 0, last: true, data: "", status: 200 }),
      wire({ type: "voice_error", id: "private-job", message: "private-message" }),
    ]) ai.event(EVENT_RAW, "dummy-peer", payload, room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "oai_response" }), room);
    const entries = networkDiagnostics.snapshot().filter(entry => entry.details.direction === "receive");
    expect(entries.slice(0, 2).map(entry => [entry.level, entry.details.event, entry.details.messageType, entry.details.reason])).toEqual([
      ["info", "ignored", "oai_response", undefined],
      ["info", "ignored", "voice_error", undefined],
    ]);
    expect(entries[2]).toMatchObject({ level: "warn", details: { event: "rejected", reason: "format", messageType: "oai_response" } });
    expect(JSON.stringify(entries)).not.toContain("private-");
    ai.disconnect();
  });

  it("公開検証を通った DID hello だけを ignored にし、不正な構造と署名を拒否する", async () => {
    networkDiagnostics.setEnabled(true);
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    const identity = await createDidIdentity();
    const peer = await nodeIdForDid(identity.did);
    const hello = await createDidHello({ identity, room, node: peer, re: false });
    const payloads = [
      hello,
      { t: DID_HELLO_TYPE, fromId: "private-did", room: "private-room", signature: "private-signature" },
      { ...hello, nonce: "" },
      { ...hello, ts: "private-timestamp" },
      { ...hello, node: "private-other-node" },
      { ...hello, signature: "A".repeat(86) },
    ];
    for (const payload of payloads) ai.event(EVENT_RAW, peer, JSON.stringify(payload), room);
    await vi.waitFor(() => {
      expect(networkDiagnostics.snapshot().filter(entry => entry.details.messageType === DID_HELLO_TYPE)).toHaveLength(payloads.length);
    });
    const entries = networkDiagnostics.snapshot().filter(entry => entry.details.messageType === DID_HELLO_TYPE);
    expect(entries.filter(entry => entry.level === "info" && entry.details.event === "ignored")).toHaveLength(1);
    const rejected = entries.filter(entry => entry.level === "warn" && entry.details.event === "rejected");
    expect(rejected).toHaveLength(payloads.length - 1);
    expect(rejected.every(entry => entry.details.reason === "format")).toBe(true);
    const serialized = JSON.stringify(entries);
    for (const secret of ["private-", identity.did, identity.privateKeyPkcs8, peer, hello.nonce, hello.signature]) {
      expect(serialized).not.toContain(secret);
    }
    ai.disconnect();
  });

  it.each(["clear", "restart"])("DID hello 検証待ちの診断を %s 後に記録しない", async action => {
    networkDiagnostics.setEnabled(true);
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", JSON.stringify({ t: DID_HELLO_TYPE }), room);
    if (action === "clear") networkDiagnostics.clear();
    else {
      networkDiagnostics.setEnabled(false);
      networkDiagnostics.setEnabled(true);
    }
    await Promise.resolve();
    expect(networkDiagnostics.snapshot()).toEqual([]);
    ai.disconnect();
  });

  it.each([
    ["network-auto", "known-peer", undefined],
    ["dummy-model", "known-peer", "dummy-model"],
  ])("%s は strictModel で対応する広告へ送る", async (model, expectedPeer, expectedModel) => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "empty-peer", wire({ type: "provider_hello", models: [] }), room);
    ai.event(EVENT_RAW, "known-peer", wire({ type: "provider_hello", models: ["dummy-model"] }), room);
    if (model !== "network-auto") ai.event(EVENT_RAW, "unknown-peer", wire({ type: "provider_hello" }), room);
    node.sendMessage.mockClear();
    const response = ai.request(messages, model);
    const [peer, payload] = node.sendMessage.mock.calls[0];
    expect(peer).toBe(expectedPeer);
    expect(payload).toBeInstanceOf(Uint8Array);
    const request = parseSent(payload);
    expect(request.model).toBe(expectedModel);
    expect(payload.byteLength).toBe(new TextEncoder().encode(JSON.stringify(request)).byteLength);
    ai.event(EVENT_RAW, peer, wire({ type: "llm_response_done", id: request.id, content: "done" }), room);
    await expect(response).resolves.toBe("done");
    ai.disconnect();
  });

  it("空のモデル一覧や要求モデルと異なる広告には要求を送らない", async () => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "empty-peer", wire({ type: "provider_hello", models: [] }), room);
    node.sendMessage.mockClear();
    await expect(ai.request(messages, "network-auto")).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    ai.event(EVENT_RAW, "different-peer", wire({ type: "provider_hello", models: ["other-model"] }), room);
    ai.event(EVENT_RAW, "unknown-peer", wire({ type: "provider_hello" }), room);
    await expect(ai.request(messages, "dummy-model")).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    expect(node.sendMessage).not.toHaveBeenCalled();
    ai.disconnect();
  });

  it("モデル未指定の legacy 提供者への送信でも再試行しない", async () => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "unknown-peer", wire({ type: "provider_hello" }), room);
    node.sendMessage.mockClear();
    const response = ai.request(messages, "network-auto");
    const request = parseSent(node.sendMessage.mock.calls[0][1]);
    expect(request.model).toBeUndefined();
    const rejection = expect(response).rejects.toThrow();
    ai.event(EVENT_RAW, "unknown-peer", wire({ type: "llm_error", id: request.id, code: "model_not_shared", message: "" }), room);
    await rejection;
    expect(node.sendMessage).toHaveBeenCalledOnce();
    ai.disconnect();
  });

  it("decode の modelInfo を保持し従量課金モデルも失敗後に再送しない", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    const modelInfo = { "dummy-model": { kind: "chat", metered: true } };
    for (const peer of ["first-peer", "second-peer"]) {
      ai.event(EVENT_RAW, peer, wire({ type: "provider_hello", models: ["dummy-model"], modelInfo }), room);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed.mock.calls.at(-1)![1]).toEqual(expect.arrayContaining([expect.objectContaining({ modelInfo })]));
    node.sendMessage.mockClear();
    const response = ai.request(messages, "dummy-model");
    const [peer, payload] = node.sendMessage.mock.calls[0];
    const request = parseSent(payload);
    const rejection = expect(response).rejects.toThrow();
    ai.event(EVENT_RAW, peer, wire({ type: "llm_error", id: request.id, code: "unsupported_service", message: "" }), room);
    await rejection;
    expect(node.sendMessage).toHaveBeenCalledOnce();
    ai.disconnect();
  });

  it("同順位の提供者を公開 API で選び、切断と再参加でも要求を再送しない", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    for (const peer of ["first-peer", "second-peer"]) {
      ai.event(EVENT_RAW, peer, wire({ type: "provider_hello", models: ["dummy-model"] }), room);
    }
    node.sendMessage.mockClear();
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    const response = ai.request(messages, "dummy-model");
    random.mockRestore();
    expect(node.sendMessage.mock.calls[0][0]).toBe("second-peer");
    const rejection = expect(response).rejects.toMatchObject({ code: "PROVIDER_DISCONNECTED" });
    ai.event(EVENT_PEER_DISCONNECTED, "second-peer", null, room);
    await rejection;
    ai.event(EVENT_ALL_CONNECTIONS_LOST, "", null, room);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(node.sendMessage.mock.calls.map(call => parseSent(call[1])).filter(message => message.type === "llm_request")).toHaveLength(1);
    ai.disconnect();
  });

  it("無効時は何も送らず、提供者の型と長さを制限する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await expect(ai.request(messages)).rejects.toThrow();
    expect(node.sendMessage).not.toHaveBeenCalled();
    await ai.setRoom(room);
    await Promise.resolve();
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: [7, "dummy-model", "x".repeat(201)] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenLastCalledWith(room, [{ peerId: "dummy-peer", models: ["dummy-model"] }], "online");
    ai.event(EVENT_RAW, "voice-peer", wire({ type: "provider_hello", services: ["tts"] }), room);
    expect(changed).toHaveBeenCalledTimes(3);
    ai.disconnect();
  });

  it("提供者が返したエラーの本文を表示しない", async () => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    const response = ai.request(messages);
    const request = parseSent(node.sendMessage.mock.calls.at(-1)![1]);
    const rejection = expect(response).rejects.toMatchObject({ name: "MistaiError", code: "REMOTE_ERROR", message: "", details: undefined });
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_error", id: request.id, message: "dummy-key dummy-private-prompt" }), room);
    await rejection;
    ai.disconnect();
  });

  it("中断済みの要求を送らず、応答待ちの要求をタイムアウト前に終了する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    node.sendMessage.mockClear();
    const controller = new AbortController();
    const response = ai.request(messages, undefined, controller.signal);
    expect(node.sendMessage).toHaveBeenCalledOnce();
    controller.abort();
    await expect(response).rejects.toMatchObject({ code: "UPSTREAM_REQUEST_FAILED" });
    await expect(ai.request(messages, undefined, controller.signal)).rejects.toMatchObject({ code: "UPSTREAM_REQUEST_FAILED" });
    expect(node.sendMessage).toHaveBeenCalledOnce();
    ai.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("同一 peer の hello 1,000 件を制限し通知を集約する（変更あり %s）", async changing => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    changed.mockClear();
    for (let index = 0; index < 1_000; index++) {
      ai.event(EVENT_RAW, "dummy-peer", wire({
        type: "provider_hello", models: [changing ? `dummy-model-${index}` : "dummy-model"], services: ["chat"],
      }), room);
    }
    expect(changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledExactlyOnceWith(room, [{ peerId: "dummy-peer", models: [changing ? "dummy-model-0" : "dummy-model"] }], "online");
    await vi.advanceTimersByTimeAsync(4_000);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: [changing ? "dummy-model-next" : "dummy-model"], services: ["chat"] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledTimes(changing ? 2 : 1);
    if (changing) expect(changed).toHaveBeenLastCalledWith(room, [{ peerId: "dummy-peer", models: ["dummy-model-next"] }], "online");
    ai.disconnect();
  });

  it("正規化した models と services が同じ広告は通知せず、変更をまとめる", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    changed.mockClear();
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: [" dummy-model-b ", "dummy-model-a", "dummy-model-a"], services: [" chat ", "tts"] }), room);
    ai.event(EVENT_RAW, "other-dummy-peer", wire({ type: "provider_hello", models: ["dummy-model"] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_000);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model-a", "dummy-model-b"], services: ["tts", "chat", "chat"] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_000);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model-a", "dummy-model-b"], services: ["tts"] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenLastCalledWith(room, [{ peerId: "other-dummy-peer", models: ["dummy-model"] }], "online");
    ai.disconnect();
  });

  it("提供者を32件に制限して最後に見た時刻が古いものから破棄する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    changed.mockClear();
    for (let index = 0; index < 32; index++) {
      ai.event(EVENT_RAW, `dummy-peer-${index}`, wire({ type: "provider_hello" }), room);
    }
    await vi.advanceTimersByTimeAsync(5_000);
    ai.event(EVENT_RAW, "dummy-peer-0", wire({ type: "provider_hello" }), room);
    ai.event(EVENT_RAW, "dummy-peer-next", wire({ type: "provider_hello" }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    const providers = changed.mock.calls.at(-1)![1];
    expect(providers).toHaveLength(32);
    expect(providers).toContainEqual({ peerId: "dummy-peer-0", models: [] });
    expect(providers).toContainEqual({ peerId: "dummy-peer-next", models: [] });
    expect(providers).not.toContainEqual({ peerId: "dummy-peer-1", models: [] });
    ai.disconnect();
  });

  it("切断時は保留中の提供者通知と受信制限を破棄する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    ai.disconnect();
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).not.toHaveBeenCalled();
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenLastCalledWith(room, [{ peerId: "dummy-peer", models: [] }], "online");
    ai.disconnect();
  });

  it("非chat広告が大量に入っても有効なchat提供者を破棄しない", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model"] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    changed.mockClear();
    for (let index = 0; index < 1_000; index++) {
      ai.event(EVENT_RAW, `dummy-voice-peer-${index}`, wire({ type: "provider_hello", services: ["tts"] }), room);
    }
    ai.event(EVENT_RAW, "dummy-voice-peer-0", wire({ type: "provider_hello", services: ["chat"] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).not.toHaveBeenCalled();
    const response = ai.request(messages, "dummy-model");
    const request = parseSent(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
    expect(vi.mocked(node.sendMessage).mock.calls.at(-1)![0]).toBe("dummy-peer");
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_done", id: request.id, content: "dummy-response" }), room);
    await expect(response).resolves.toBe("dummy-response");
    await vi.advanceTimersByTimeAsync(5_000);
    ai.event(EVENT_RAW, "dummy-new-peer", wire({ type: "provider_hello", services: ["chat"] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledExactlyOnceWith(room, [
      { peerId: "dummy-peer", models: ["dummy-model"] }, { peerId: "dummy-new-peer", models: [] },
    ], "online");
    ai.disconnect();
  });

  it("models は重複除去と並べ替えの後で100件に制限する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    const models = Array.from({ length: 105 }, (_, index) => `dummy-model-${index.toString().padStart(3, "0")}`);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: [...Array(100).fill(models[0]), ...models] }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenLastCalledWith(room, [{ peerId: "dummy-peer", models: models.slice(0, 100) }], "online");
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(4_000);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: [...models].reverse() }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).not.toHaveBeenCalled();
    ai.disconnect();
  });

  it("上限から破棄したpeerの再広告も5秒制限し、その後は同じ広告で復帰できる", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    for (let index = 0; index < 33; index++) {
      ai.event(EVENT_RAW, `dummy-peer-${index}`, wire({ type: "provider_hello" }), room);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed.mock.calls.at(-1)![1]).not.toContainEqual({ peerId: "dummy-peer-0", models: [] });
    changed.mockClear();
    ai.event(EVENT_RAW, "dummy-peer-0", wire({ type: "provider_hello" }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    ai.event(EVENT_RAW, "dummy-peer-0", wire({ type: "provider_hello" }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls.at(-1)![1]).toHaveLength(32);
    expect(changed.mock.calls.at(-1)![1]).toContainEqual({ peerId: "dummy-peer-0", models: [] });
    ai.disconnect();
  });

  it("provider_hello の modelInfo を保持して差分変更を通知し、未設定時は省略する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    changed.mockClear();
    ai.event(EVENT_RAW, "dummy-peer", wire({
      type: "provider_hello",
      models: ["ace-step-1.5-turbo", "heartmula-oss-3b"],
      services: ["chat", "oai"],
      modelInfo: {
        "ace-step-1.5-turbo": { kind: "music", metered: true },
        "heartmula-oss-3b": { kind: "music" },
        "unshared": { kind: "music" },
      },
    }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenLastCalledWith(room, [{
      peerId: "dummy-peer",
      models: ["ace-step-1.5-turbo", "heartmula-oss-3b"],
      modelInfo: {
        "ace-step-1.5-turbo": { kind: "music", metered: true },
        "heartmula-oss-3b": { kind: "music" },
      },
    }], "online");
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(5_000);
    ai.event(EVENT_RAW, "dummy-peer", wire({
      type: "provider_hello",
      models: ["ace-step-1.5-turbo", "heartmula-oss-3b"],
      services: ["chat", "oai"],
      modelInfo: {
        "ace-step-1.5-turbo": { kind: "music" },
        "heartmula-oss-3b": { kind: "music" },
      },
    }), room);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledTimes(1);
    ai.disconnect();
  });

  it("heartbeat chunk が続いても 200 秒で終了する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    await Promise.resolve();
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    const response = ai.request(messages);
    const rejection = expect(response).rejects.toMatchObject({ name: "MistaiError", code: "REQUEST_TIMEOUT" });
    const request = parseSent(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
    await vi.advanceTimersByTimeAsync(190_000);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_chunk", id: request.id, delta: "" }), room);
    await vi.advanceTimersByTimeAsync(10_000);
    await rejection;
    ai.disconnect();
  });

  it("応答累積サイズと不正な seq のバッファを制限する", async () => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    await Promise.resolve();
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    const response = ai.request(messages);
    const rejection = expect(response).rejects.toThrow();
    const request = parseSent(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_chunk", id: request.id, delta: "", seq: 1_000_000 }), room);
    await rejection;
    ai.disconnect();
  });

  it("切り替え中に古い参加処理が完了しても古いルームを離脱する", async () => {
    const { node, rooms } = fakeNode();
    let joined: () => void = () => {};
    vi.mocked(node.joinRoomAsync).mockImplementationOnce(() => new Promise<void>(resolve => { joined = resolve; }));
    const ai = new AiNetwork(node, vi.fn(), rooms);
    const joining = ai.setRoom(room);
    await ai.setRoom("next-dummy-room");
    joined();
    await joining;
    expect(node.leaveRoom).toHaveBeenLastCalledWith(room);
    expect(ai.roomId).toBe("next-dummy-room");
    ai.disconnect();
  });

  it.each([false, true])("参加待ち中の全切断後に古い参加が完了しても online にせず再試行する（参加失敗 %s）", async failed => {
    vi.useFakeTimers();
    const { node, rooms, emit } = fakeNode();
    let complete: () => void = () => {};
    vi.mocked(node.joinRoomAsync).mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      complete = failed ? () => reject(new Error("dummy join failure")) : resolve;
    }));
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    const joining = ai.setRoom(room);
    emit(EVENT_ALL_CONNECTIONS_LOST);
    expect(changed).toHaveBeenLastCalledWith(room, [], "error");
    changed.mockClear();
    complete();
    await joining;
    expect(changed).not.toHaveBeenCalled();
    expect(node.sendMessage).not.toHaveBeenCalled();
    if (!failed) expect(node.leaveRoom).toHaveBeenCalledWith(room);
    await expect(ai.request(messages)).rejects.toMatchObject({ name: "MistaiError" });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenLastCalledWith(room, [], "online");
    expect(node.sendMessage).toHaveBeenCalledWith("", wireBytes({ type: "consumer_hello" }), 0, room);
    ai.disconnect();
  });

  it("応答の累積上限を超えると要求を終了する", async () => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    const response = ai.request(messages);
    const rejection = expect(response).rejects.toMatchObject({ code: "UPSTREAM_BAD_RESPONSE" });
    const request = parseSent(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
    for (let seq = 0; seq < 3; seq++) {
      ai.event(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_chunk", id: request.id, delta: "x".repeat(50_000), seq }), room);
    }
    await rejection;
    ai.disconnect();
  });
});

describe("既存ルームとの配送分離", () => {
  it("タスクごとの AI ルームへ配送し、解除したルームの要求と購読を停止する", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = fakeNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    const otherRoom = "dummy-second-ai-room";
    const publication: PublishMessage = { target: "offscreen", type: "publish", nodeId: "dummy-local", global: "off",
      rev: 1, tracks: [], profile: { vector: [], position: [0, 0, 0] }, aiRoomIds: [room, otherRoom, room] };
    host.publish(publication);
    await host.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(node.joinRoomAsync.mock.calls.map(([id]) => id)).toEqual([room, otherRoom]);
    emit(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model"] }), room);
    emit(EVENT_RAW, "dummy-second-peer", wire({ type: "provider_hello", models: ["dummy-model"] }), otherRoom);
    const first = host.requestAi(room, messages, "dummy-model", undefined, "high");
    const firstCall = node.sendMessage.mock.calls.at(-1)!;
    const firstRequest = parseSent(firstCall[1]);
    expect(firstCall[0]).toBe("dummy-peer");
    expect(firstCall[3]).toBe(room);
    expect(firstRequest.reasoning_effort).toBe("high");
    const second = host.requestAi(otherRoom, messages, "dummy-model");
    const secondCall = node.sendMessage.mock.calls.at(-1)!;
    const secondRequest = parseSent(secondCall[1]);
    expect(secondCall[0]).toBe("dummy-second-peer");
    expect(secondCall[3]).toBe(otherRoom);
    // A matching ID received in another room cannot satisfy the first consumer.
    emit(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_done", id: firstRequest.id, content: "wrong room" }), otherRoom);
    emit(EVENT_RAW, "dummy-peer", wire({ type: "llm_response_done", id: firstRequest.id, content: "first" }), room);
    await expect(first).resolves.toBe("first");
    const rejection = expect(second).rejects.toThrow();
    host.publish({ ...publication, aiRoomIds: [room] });
    await rejection;
    expect(node.leaveRoom).toHaveBeenCalledWith(otherRoom);
    await expect(host.requestAi(otherRoom, messages)).rejects.toThrow();
    notify.mockClear();
    emit(EVENT_RAW, "dummy-second-peer", wire({ type: "llm_response_done", id: secondRequest.id, content: "late" }), otherRoom);
    expect(notify).not.toHaveBeenCalled();
    host.stop();
    expect(node.leaveRoom).toHaveBeenCalledWith(room);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("AI と jukebox の peer/raw/AOI イベントを各ルームに隔離する", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = fakeNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish({ target: "offscreen", type: "publish", nodeId: "dummy-local", global: "share",
      rev: 1, tracks: [], profile: { vector: [], position: [0, 0, 0] }, aiRoomId: room } satisfies PublishMessage);
    await host.start();
    expect(node.joinRoomAsync).toHaveBeenCalledWith(room);
    expect(node.joinRoomAsync).toHaveBeenCalledWith(JUKEBOX_ROOM_ID);
    expect(vi.mocked(node.updatePosition).mock.calls.every(call => call[3] === JUKEBOX_ROOM_ID)).toBe(true);
    notify.mockClear();
    vi.mocked(node.sendMessage).mockClear();
    emit(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), JUKEBOX_ROOM_ID);
    expect(notify).not.toHaveBeenCalled();
    emit(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ type: "ai-providers", roomId: room }));
    notify.mockClear();
    emit(EVENT_AOI_ENTERED);
    emit(EVENT_RAW, "dummy-peer", JSON.stringify({ t: "hello", v: 1, name: "ダミー", profile: { vector: [], position: [0, 0, 0] }, rev: 1, count: 0 }));
    expect(notify).not.toHaveBeenCalled();
    emit(EVENT_PEER_CONNECTED);
    expect(node.sendMessage).toHaveBeenLastCalledWith("dummy-peer", wireBytes({ type: "consumer_hello" }), 0, room);
    emit(EVENT_PEER_CONNECTED, "jukebox-peer", "", JUKEBOX_ROOM_ID);
    const last = vi.mocked(node.sendMessage).mock.calls.at(-1)!;
    expect(parseSent(last[1]).t).toBe("hello");
    expect(last[3]).toBe(JUKEBOX_ROOM_ID);
    notify.mockClear();
    emit(EVENT_ALL_CONNECTIONS_LOST);
    expect(notify.mock.calls.every(([event]) => event.type === "ai-providers")).toBe(true);
    host.stop();
  });
});
