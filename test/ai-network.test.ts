import { acquireExtraRoom } from "@tik-choco/mistseed";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_AOI_ENTERED, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_RAW } from "@tik-choco/mistlib-web";
import { JUKEBOX_ROOM_ID } from "../src/core/constants";
import { AiNetwork } from "../src/offscreen/ai-network";
import { OffscreenHost } from "../src/offscreen/host";
import { deadline } from "../src/offscreen/host";
import type { RoomManager } from "../src/offscreen/host";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import type { PublishMessage } from "../src/shared/messages";

const room = "dummy-ai-room";
const messages = [{ role: "user" as const, content: "ダミー曲のタグ" }];
const wire = (data: object) => JSON.stringify({ v: 1, ...data });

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

afterEach(() => vi.useRealTimers());

describe("AI Network consumer", () => {
  it("ConsumerService のリクエストを送信し、順序付き chunk と done を結合する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = fakeNode();
    const changed = vi.fn();
    const ai = new AiNetwork(node, changed, rooms);
    await ai.setRoom(room);
    await Promise.resolve();
    expect(node.sendMessage).toHaveBeenCalledWith("", wire({ type: "consumer_hello" }), 0, room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello", models: ["dummy-model"], services: ["chat"] }), room);
    const response = ai.request(messages, "dummy-model");
    const request = JSON.parse(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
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
    const request = JSON.parse(node.sendMessage.mock.calls.at(-1)![1]);
    const rejection = expect(response).rejects.toThrow("AI の提供者に接続できませんでした");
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
    await expect(response).rejects.toThrow();
    await expect(ai.request(messages, undefined, controller.signal)).rejects.toThrow();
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
    const request = JSON.parse(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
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
    const rejection = expect(response).rejects.toThrow("AI の提供者");
    const request = JSON.parse(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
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
    const request = JSON.parse(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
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
    await expect(ai.request(messages)).rejects.toThrow("AI の提供者");

    await vi.advanceTimersByTimeAsync(5_000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenLastCalledWith(room, [], "online");
    expect(node.sendMessage).toHaveBeenCalledWith("", wire({ type: "consumer_hello" }), 0, room);
    ai.disconnect();
  });

  it("応答の累積上限を超えると要求を終了する", async () => {
    const { node, rooms } = fakeNode();
    const ai = new AiNetwork(node, vi.fn(), rooms);
    await ai.setRoom(room);
    ai.event(EVENT_RAW, "dummy-peer", wire({ type: "provider_hello" }), room);
    const response = ai.request(messages);
    const rejection = expect(response).rejects.toThrow();
    const request = JSON.parse(vi.mocked(node.sendMessage).mock.calls.at(-1)![1]);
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
    const firstRequest = JSON.parse(firstCall[1]);
    expect(firstCall[0]).toBe("dummy-peer");
    expect(firstCall[3]).toBe(room);
    expect(firstRequest.reasoning_effort).toBe("high");
    const second = host.requestAi(otherRoom, messages, "dummy-model");
    const secondCall = node.sendMessage.mock.calls.at(-1)!;
    const secondRequest = JSON.parse(secondCall[1]);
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
    expect(node.sendMessage).toHaveBeenLastCalledWith("dummy-peer", wire({ type: "consumer_hello" }), 0, room);
    emit(EVENT_PEER_CONNECTED, "jukebox-peer", "", JUKEBOX_ROOM_ID);
    const last = vi.mocked(node.sendMessage).mock.calls.at(-1)!;
    expect(JSON.parse(last[1]).t).toBe("hello");
    expect(last[3]).toBe(JUKEBOX_ROOM_ID);
    notify.mockClear();
    emit(EVENT_ALL_CONNECTIONS_LOST);
    expect(notify.mock.calls.every(([event]) => event.type === "ai-providers")).toBe(true);
    host.stop();
  });
});
