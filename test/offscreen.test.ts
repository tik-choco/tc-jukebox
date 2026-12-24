import { acquireExtraRoom } from "@tik-choco/mistseed";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_AOI_ENTERED, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW,
  EVENT_NEIGHBORS, EVENT_ROOM_LEFT } from "@tik-choco/mistlib-web";
import { FEATURE_DIM, JUKEBOX_ROOM_ID, PEER_TTL_MS, PROTOCOL_VERSION } from "../src/core/constants";
import type { FriendOffscreenRequest, GlobalRejoinRequest, OffscreenEvent, PublishMessage } from "../src/shared/messages";
import { OffscreenHost, retryDelay } from "../src/offscreen/host";
import { deadline } from "../src/offscreen/host";
import type { RoomManager } from "../src/offscreen/host";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import type { NetworkDiagnosticsRequest } from "../src/shared/network-diagnostics";
import { networkDiagnostics } from "../src/shared/network-diagnostics";
import { fitSharedTracks, ProtocolHost } from "../src/offscreen/protocol";

const published: PublishMessage = {
  target: "offscreen", type: "publish", nodeId: "local", rev: 3, global: "share",
  profile: { vector: Array(FEATURE_DIM).fill(0), position: [0.2, -0.3, 0.4] },
  tracks: [{ track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: ["rock"] }, rating: 1 }],
};
const hello = (rev = 5) => JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, name: "相手", profile: published.profile, rev, count: 1 });

afterEach(() => {
  networkDiagnostics.setEnabled(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock("@tik-choco/mistlib");
  vi.doUnmock("@tik-choco/mistlib-web");
  vi.doUnmock("@tik-choco/mistseed");
  vi.doUnmock("../src/offscreen/friend-network");
  vi.doUnmock("../src/offscreen/vault-runtime");
});

describe("offscreen のプロトコル", () => {
  it("reports incompatible GLOBAL hello versions without accepting them or requesting tracks", () => {
    const send = vi.fn();
    const notify = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, notify, () => 0, "self");
    const payload = JSON.stringify({ t: "hello", v: PROTOCOL_VERSION + 1, profile: { future: true } });
    host.receive("peer", payload);
    expect(notify).not.toHaveBeenCalled();
    host.publish({ ...published, global: "receive" });
    host.receive("self", payload);
    host.receive("", payload);
    host.receive("peer", payload);
    expect(notify).toHaveBeenCalledExactlyOnceWith({ target: "background", type: "peer-version", id: "peer", version: PROTOCOL_VERSION + 1 });
    expect(send).not.toHaveBeenCalled();
  });
  it("未設定と off はすべての GLOBAL 送受信を止める", () => {
    const send = vi.fn();
    const position = vi.fn();
    const notify = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: position }, notify);
    host.receive("peer", hello());
    host.publish({ ...published, global: undefined });
    host.receive("peer", hello());
    host.publish({ ...published, global: "off" });
    host.receive("peer", JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION }));
    expect(send).not.toHaveBeenCalled();
    expect(position).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("receive は list-req だけを送りリストを受け取り、share の撤回直後にも公開しない", () => {
    const send = vi.fn();
    const position = vi.fn();
    const notify = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: position }, notify);
    host.publish({ ...published, global: "receive" });
    host.hello("peer");
    host.receive("peer", hello());
    host.receive("peer", JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION }));
    host.receive("peer", JSON.stringify({ t: "list", v: PROTOCOL_VERSION, rev: 5, tracks: published.tracks }));
    expect(send.mock.calls.map(([, payload]) => JSON.parse(payload).t)).toEqual(["list-req"]);
    expect(position).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ type: "peer-list", tracks: published.tracks }));
    host.publish(published);
    send.mockClear();
    position.mockClear();
    host.publish({ ...published, global: "receive" });
    host.hello();
    host.receive("another-peer", JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION }));
    expect(send).not.toHaveBeenCalled();
    expect(position).not.toHaveBeenCalled();
  });
  it("同じ版の list 返信をピアごとに 30 秒間制限する", () => {
    let now = 0;
    const send = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, vi.fn(), () => now);
    const request = JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION });
    host.publish(published);
    send.mockClear();
    host.receive("peer", request);
    now = 10_000;
    host.receive("peer", request);
    host.receive("other-peer", request);
    now = 30_000;
    host.receive("peer", request);
    expect(send.mock.calls.map(([to]) => to)).toEqual(["peer", "other-peer"]);
    now = 30_001;
    host.receive("peer", request);
    expect(send).toHaveBeenCalledTimes(3);
    expect(JSON.parse(send.mock.calls[2][1])).toMatchObject({ t: "list", rev: published.rev });
  });

  it("共有版が変われば 30 秒以内でもすぐに list を返信する", () => {
    const send = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, vi.fn(), () => 0);
    const request = JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION });
    host.publish(published);
    host.receive("peer", request);
    host.publish({ ...published, rev: published.rev + 1 });
    send.mockClear();
    host.receive("peer", request);
    host.receive("peer", request);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ t: "list", rev: published.rev + 1 });
  });

  it("共有 list を UTF-8 の 64 KiB 内に収め、hello の曲数も一致させる", () => {
    const tracks = Array.from({ length: 150 }, (_, i) => ({
      ...published.tracks[0], track: { ...published.tracks[0].track, title: `日本語の曲${i}`, tags: Array(12).fill("日本語タグ".repeat(8)), artwork: `https://i.ytimg.com/${"x".repeat(600)}` },
    }));
    const send = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, vi.fn());
    host.publish({ ...published, tracks });
    const advertised = JSON.parse(send.mock.calls[0][1]);
    host.receive("peer", JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION }));
    const wire = send.mock.calls[1][1];
    const list = JSON.parse(wire);
    expect(new TextEncoder().encode(wire).byteLength).toBeLessThanOrEqual(65536);
    expect(list.tracks.length).toBeGreaterThan(0);
    expect(list.tracks.length).toBeLessThan(150);
    expect(advertised.count).toBe(list.tracks.length);
    const oversized = { ...published.tracks[0], track: { ...published.tracks[0].track, artwork: `https://i.ytimg.com/${"x".repeat(65536)}` } };
    expect(fitSharedTracks(3, [oversized, published.tracks[0]])).toEqual(published.tracks);
  });

  it("MistNode を模した転送先で hello → list-req → list を往復する", () => {
    const eventsA: OffscreenEvent[] = [];
    const eventsB: OffscreenEvent[] = [];
    const aSend = vi.fn((to: string, wire: string) => { expect(to).toBe("b"); b.receive("a", wire); });
    const bSend = vi.fn((to: string, wire: string) => { expect(to).toBe("a"); a.receive("b", wire); });
    const position = vi.fn();
    const a = new ProtocolHost({ sendMessage: aSend, updatePosition: position }, event => eventsA.push(event));
    const b = new ProtocolHost({ sendMessage: bSend, updatePosition: position }, event => eventsB.push(event));
    // Publishing is a broadcast, so route it through the simulated shared room.
    aSend.mockImplementation((_to, wire) => b.receive("a", new TextEncoder().encode(wire)));
    bSend.mockImplementation((_to, wire) => a.receive("b", new TextEncoder().encode(wire)));
    a.publish({ ...published, nodeId: "a" });
    b.publish({ ...published, nodeId: "b", rev: 7 });
    a.hello("b");
    expect(eventsA.map(event => event.type)).toEqual(["peer-hello", "peer-list"]);
    expect(eventsB.map(event => event.type)).toEqual(["peer-hello", "peer-list"]);
    expect(eventsA.at(-1)).toMatchObject({ type: "peer-list", id: "b", rev: 7, tracks: published.tracks });
    expect(position).toHaveBeenCalledWith(20, -30, 40);
    expect(aSend.mock.calls.some(([to, wire]) => to === "b" && JSON.parse(wire).t === "list-req")).toBe(true);
  });

  it("受信済みの版は再取得せず、版変更と 7 日失効時に要求する", () => {
    let now = 0;
    const send = vi.fn();
    const notify = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, notify, () => now);
    host.publish(published);
    host.receive("peer", hello());
    host.receive("peer", JSON.stringify({ t: "list", v: PROTOCOL_VERSION, rev: 5, tracks: published.tracks }));
    send.mockClear();
    host.receive("peer", hello());
    expect(send).not.toHaveBeenCalled();
    host.receive("peer", hello(6));
    expect(send).toHaveBeenCalledTimes(1);
    now = PEER_TTL_MS;
    host.receive("peer", hello());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("refetches the same revision after the worker evicts its saved list", async () => {
    const send = vi.fn();
    let needsList = false;
    const notify = vi.fn(async () => ({ needsList }));
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, notify);
    host.publish({ ...published, global: "receive" });
    host.receive("dummy-peer", hello());
    host.receive("dummy-peer", JSON.stringify({ t: "list", v: PROTOCOL_VERSION, rev: 5, tracks: published.tracks }));
    send.mockClear();
    host.receive("dummy-peer", hello());
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    needsList = true;
    host.receive("dummy-peer", hello());
    await Promise.resolve();
    expect(send).toHaveBeenCalledExactlyOnceWith("dummy-peer", JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION }));
    host.receive("dummy-peer", JSON.stringify({ t: "list", v: PROTOCOL_VERSION, rev: 5, tracks: published.tracks }));
    needsList = false;
    send.mockClear();
    host.receive("dummy-peer", hello());
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["hello", "list", "peer-left", "disconnect", "off"])("ignores a stale missing-list response after %s", async change => {
    const send = vi.fn();
    let resolve!: (value: { needsList: boolean }) => void;
    const notify = vi.fn((): unknown => undefined);
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, notify);
    host.publish({ ...published, global: "receive" });
    const list = JSON.stringify({ t: "list", v: PROTOCOL_VERSION, rev: 5, tracks: published.tracks });
    host.receive("dummy-peer", hello());
    host.receive("dummy-peer", list);
    send.mockClear();
    notify.mockImplementationOnce(() => new Promise<{ needsList: boolean }>(finish => { resolve = finish; }));
    host.receive("dummy-peer", hello());
    if (change === "hello") host.receive("dummy-peer", hello());
    if (change === "list") host.receive("dummy-peer", list);
    if (change === "peer-left") host.peerLeft("dummy-peer");
    if (change === "disconnect") host.disconnect();
    if (change === "off") host.publish({ ...published, global: "off" });
    resolve({ needsList: true });
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
  });

  it("壊れたデータ・別バージョン・hello のない list を転送しない", () => {
    const notify = vi.fn();
    const host = new ProtocolHost({ sendMessage: vi.fn(), updatePosition: vi.fn() }, notify);
    host.publish(published);
    host.receive("peer", "not json");
    host.receive("peer", JSON.stringify({ t: "hello", v: 999 }));
    host.receive("peer", JSON.stringify({ t: "list", v: PROTOCOL_VERSION, rev: 5, tracks: published.tracks }));
    expect(notify).toHaveBeenCalledExactlyOnceWith({ target: "background", type: "peer-version", id: "peer", version: 999 });
    host.receive("peer", hello());
    host.receive("peer", JSON.stringify({ t: "list", v: PROTOCOL_VERSION, rev: 5, tracks: [
      { track: { ...published.tracks[0].track, artwork: "https://evil.example/image" }, rating: 9 },
    ] }));
    expect(notify.mock.calls.at(-1)?.[0].tracks[0]).toMatchObject({ rating: 1, track: { artwork: undefined } });
  });
});

function mockNode() {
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
  const emit = (type: number, from = "peer", payload: unknown = "", roomId = JUKEBOX_ROOM_ID) => {
    if (roomId) for (const handler of subscribers.get(roomId) ?? []) handler(type, from, payload);
    else if ([2, 3, 4, 5, 6, 8, 9].includes(type)) {
      for (const handlers of subscribers.values()) for (const handler of handlers) handler(4, "", null);
    }
  };
  return { node, rooms, emit };
}

describe("offscreen の接続管理", () => {
  it("off は GLOBAL リースを取らず、receive で参加して off で即解放する", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const acquire = vi.spyOn(rooms, "acquire");
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    await host.start();
    expect(acquire).not.toHaveBeenCalled();
    host.publish({ ...published, global: "receive" });
    await vi.advanceTimersByTimeAsync(0);
    expect(acquire).toHaveBeenCalledExactlyOnceWith(JUKEBOX_ROOM_ID);
    emit(EVENT_AOI_ENTERED);
    expect(notify.mock.calls.some(([event]) => event.type === "peer-aoi")).toBe(false);
    emit(EVENT_RAW, "peer", hello());
    expect(node.sendMessage.mock.calls.map(([, payload]) => JSON.parse(payload).t)).toEqual(["list-req"]);
    expect(node.updatePosition).not.toHaveBeenCalled();
    host.publish({ ...published, global: "off" });
    expect(node.leaveRoom).toHaveBeenCalledExactlyOnceWith(JUKEBOX_ROOM_ID);
    node.sendMessage.mockClear();
    emit(EVENT_RAW, "peer", hello());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(node.sendMessage).not.toHaveBeenCalled();
    expect(acquire).toHaveBeenCalledTimes(1);
    host.stop();
  });
  it("ピア離脱と全切断後の再接続では list 返信の制限を解除する", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const host = new OffscreenHost(node, vi.fn(), rooms);
    host.publish(published);
    await host.start();
    const request = JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION });
    const replies = () => vi.mocked(node.sendMessage).mock.calls.filter(([, wire]) => JSON.parse(wire).t === "list");
    emit(EVENT_RAW, "peer", request);
    emit(EVENT_RAW, "other-peer", request);
    emit(EVENT_PEER_DISCONNECTED, "peer");
    emit(EVENT_RAW, "peer", request);
    emit(EVENT_RAW, "other-peer", request);
    expect(replies().map(([to]) => to)).toEqual(["peer", "other-peer", "peer"]);
    emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, "");
    emit(EVENT_RAW, "peer", request);
    await vi.advanceTimersByTimeAsync(1000);
    emit(EVENT_RAW, "peer", request);
    emit(EVENT_RAW, "other-peer", request);
    expect(replies().map(([to]) => to)).toEqual(["peer", "other-peer", "peer", "peer", "other-peer"]);
    host.stop();
  });

  it("参加時・相手接続時・60 秒ごと・publish 更新時に hello を送る", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    await host.start();
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    emit(EVENT_PEER_CONNECTED);
    expect(node.sendMessage).toHaveBeenLastCalledWith("peer", expect.any(String), 0, JUKEBOX_ROOM_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "online", reason: "global-joined" });
    host.publish({ ...published, rev: 4 });
    expect(node.sendMessage).toHaveBeenCalledTimes(4);
    host.stop();
  });

  it("別ルームを無視し、AOI と全切断イベントを background に送る", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    await host.start();
    notify.mockClear();
    emit(EVENT_RAW, "peer", hello(), "別ルーム");
    emit(EVENT_AOI_ENTERED, "peer", undefined, "別ルーム");
    expect(notify).not.toHaveBeenCalled();
    emit(EVENT_AOI_ENTERED);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "peer-aoi", id: "peer", nearby: true });
    emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, "");
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "offline", reason: "all-connections-lost" });
    host.stop();
  });

  it("30 秒で参加を打ち切り、指数バックオフで同じノードを再試行する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = mockNode();
    vi.mocked(node.joinRoomAsync).mockImplementationOnce(() => new Promise(() => {}));
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    const start = host.start();
    await vi.advanceTimersByTimeAsync(30_000);
    await start;
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "error", reason: "global-join-failed" });
    expect(node.leaveRoom).toHaveBeenCalledWith(JUKEBOX_ROOM_ID);
    await vi.advanceTimersByTimeAsync(1000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(2);
    expect(node.init).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "online", reason: "global-joined" });
    expect([0, 1, 2, 8, 9, 20].map(retryDelay)).toEqual([1000, 2000, 4000, 256000, 300000, 300000]);
    host.stop();
  });

  it("参加直後の全切断を繰り返しても毎秒は再参加せず、安定した接続の後だけ待ち時間を戻す", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const host = new OffscreenHost(node, vi.fn(), rooms);
    host.publish(published);
    await host.start();
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(1);
    for (const [joins, delay] of [[2, 1000], [3, 2000], [4, 4000], [5, 8000]]) {
      emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, JUKEBOX_ROOM_ID);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(node.joinRoomAsync).toHaveBeenCalledTimes(joins - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(node.joinRoomAsync).toHaveBeenCalledTimes(joins);
    }
    // Five minutes of rapid drops costs only a handful of joins.
    for (let index = 0; index < 20; index++) {
      emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, JUKEBOX_ROOM_ID);
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(vi.mocked(node.joinRoomAsync).mock.calls.length).toBeLessThan(12);
    await vi.advanceTimersByTimeAsync(300_000);
    const joined = vi.mocked(node.joinRoomAsync).mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, JUKEBOX_ROOM_ID);
    await vi.advanceTimersByTimeAsync(1000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(joined + 1);
    host.stop();
  });

  it("相手とつながっている GLOBAL は再参加せず、復帰通知は再参加を30秒以上待つ", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const acquire = vi.spyOn(rooms, "acquire");
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    await host.start();
    expect(acquire).toHaveBeenCalledTimes(1);
    networkDiagnostics.setEnabled(true);
    networkDiagnostics.clear();
    node.isRoomJoined.mockReturnValue(true);
    emit(EVENT_PEER_CONNECTED);
    notify.mockClear();
    for (let index = 0; index < 5; index++) host.rejoin();
    await vi.advanceTimersByTimeAsync(0);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(node.leaveRoom).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "online", reason: "global-joined" });

    emit(EVENT_PEER_DISCONNECTED);
    host.rejoin();
    await vi.advanceTimersByTimeAsync(0);
    expect(acquire).toHaveBeenCalledTimes(1);
    host.rejoin();
    host.rejoin();
    await vi.advanceTimersByTimeAsync(29_999);
    host.rejoin();
    await vi.advanceTimersByTimeAsync(0);
    expect(acquire).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(acquire).toHaveBeenCalledTimes(2);
    host.rejoin();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(acquire).toHaveBeenCalledTimes(3);
    expect(networkDiagnostics.snapshot().map(entry => entry.details.reason)).toEqual(expect.arrayContaining(["rejoin-connected", "rejoin-cooldown"]));
    networkDiagnostics.setEnabled(false);
    host.stop();
  });

  it("初期化失敗から再初期化して復旧する", async () => {
    vi.useFakeTimers();
    const { node, rooms } = mockNode();
    vi.mocked(node.init).mockRejectedValueOnce(new Error("初期化失敗"));
    const host = new OffscreenHost(node, vi.fn(), rooms);
    host.publish(published);
    await host.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(node.init).toHaveBeenCalledTimes(2);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(1);
    host.stop();
  });

  it("参加待ちの全切断後に古い参加が完了しても offline と再試行を保つ", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    let finish: () => void = () => {};
    node.joinRoomAsync.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    const starting = host.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(1);

    emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, "");
    finish();
    await starting;
    expect(node.leaveRoom).toHaveBeenCalledWith(JUKEBOX_ROOM_ID);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "offline", reason: "all-connections-lost" });
    expect(node.sendMessage).not.toHaveBeenCalled();
    expect(node.updatePosition).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "online", reason: "global-joined" });
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    host.stop();
  });

  it("全切断後は古い参加の完了を待たずに再試行し、古い失敗で現行リースを解放しない", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    let fail: (error: Error) => void = () => {};
    const ready = new Promise<void>((_resolve, reject) => { fail = reject; });
    const currentRelease = vi.fn();
    const acquire = vi.spyOn(rooms, "acquire")
      .mockReturnValueOnce({ ready, release: vi.fn() })
      .mockReturnValueOnce({ ready: Promise.resolve(), release: currentRelease });
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    const starting = host.start();
    await vi.advanceTimersByTimeAsync(0);
    emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, "");
    await vi.advanceTimersByTimeAsync(1000);
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "online", reason: "global-joined" });
    notify.mockClear();

    fail(new Error("古い参加失敗"));
    await starting;
    expect(notify).not.toHaveBeenCalled();
    expect(currentRelease).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(acquire).toHaveBeenCalledTimes(2);
    host.stop();
  });

  it("初期化待ちの間に停止したら購読と参加を開始しない", async () => {
    const { node, rooms } = mockNode();
    let finish: () => void = () => {};
    rooms.ensureReady = () => new Promise<void>(resolve => { finish = resolve; });
    const subscribe = vi.spyOn(rooms, "subscribe");
    const host = new OffscreenHost(node, vi.fn(), rooms);
    host.publish(published);
    const starting = host.start();
    host.stop();
    finish();
    await starting;
    expect(subscribe).not.toHaveBeenCalled();
    expect(node.joinRoomAsync).not.toHaveBeenCalled();
  });

  it("参加中のルームへの無所属 topology hint は hello で更新する", async () => {
    const { node, rooms, emit } = mockNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    await host.start();
    node.isRoomJoined.mockReturnValue(true);
    node.sendMessage.mockClear();
    notify.mockClear();
    emit(EVENT_PEER_CONNECTED, "", null, "");
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(node.sendMessage.mock.calls[0][1]).t).toBe("hello");
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
    host.stop();
  });

  it("GLOBAL の topology refresh は 5 秒間でまとめ、個別 hello と announce は間引かない", async () => {
    vi.useFakeTimers();
    networkDiagnostics.setEnabled(true);
    const { node, rooms, emit } = mockNode();
    const host = new OffscreenHost(node, vi.fn(), rooms);
    host.publish(published);
    await host.start();
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    node.isRoomJoined.mockReturnValue(true);
    node.sendMessage.mockClear();
    await vi.advanceTimersByTimeAsync(58_000);
    const refresh = () => emit(EVENT_PEER_CONNECTED, "", null, "");
    refresh();
    refresh();
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    expect(networkDiagnostics.snapshot().some(entry => entry.details.kind === "refresh" && entry.details.room === "GLOBAL")).toBe(true);
    emit(EVENT_PEER_CONNECTED);
    expect(node.sendMessage.mock.calls.map(([to]) => to)).toEqual(["", "peer"]);
    vi.advanceTimersByTime(1_000);
    refresh();
    vi.advanceTimersByTime(1_000);
    expect(node.sendMessage.mock.calls.map(([to]) => to)).toEqual(["", "peer", ""]);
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
    expect(node.sendMessage.mock.calls.every(([, payload]) => JSON.parse(payload).t === "hello")).toBe(true);
    host.stop();
  });

  it.each(["stop", "off", "room left"])("GLOBAL の保留中の refresh hello を %s で解除する", async action => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const host = new OffscreenHost(node, vi.fn(), rooms);
    host.publish(published);
    await host.start();
    node.isRoomJoined.mockReturnValue(true);
    const timers = vi.getTimerCount();
    emit(EVENT_NEIGHBORS, "", null);
    vi.advanceTimersByTime(1_000);
    emit(EVENT_NEIGHBORS, "", null);
    expect(vi.getTimerCount()).toBe(timers + 1);
    if (action === "stop") host.stop();
    else if (action === "off") {
      host.publish({ ...published, global: "off" });
      host.publish(published);
      await vi.advanceTimersByTimeAsync(0);
      node.sendMessage.mockClear();
      emit(EVENT_NEIGHBORS, "", null);
      expect(node.sendMessage).toHaveBeenCalledTimes(1);
    } else emit(EVENT_ROOM_LEFT, "", null);
    expect(vi.getTimerCount()).toBe(action === "stop" ? 0 : timers);
    node.sendMessage.mockClear();
    vi.advanceTimersByTime(5_000);
    expect(node.sendMessage).not.toHaveBeenCalled();
    host.stop();
  });

  it.each([EVENT_ALL_CONNECTIONS_LOST, EVENT_NEIGHBORS])("GLOBAL の全切断（event %s）で refresh の保留を破棄する", async type => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify, rooms);
    host.publish(published);
    await host.start();
    node.isRoomJoined.mockReturnValue(true);
    emit(EVENT_NEIGHBORS, "", null);
    vi.advanceTimersByTime(1_000);
    emit(EVENT_NEIGHBORS, "", null);
    node.sendMessage.mockClear();
    node.isRoomJoined.mockReturnValue(false);
    emit(type, "", null);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "offline", reason: "all-connections-lost" });
    expect(vi.getTimerCount()).toBe(2); // announce and retry
    await vi.advanceTimersByTimeAsync(1_000);
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    node.isRoomJoined.mockReturnValue(true);
    emit(EVENT_NEIGHBORS, "", null);
    expect(node.sendMessage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(node.sendMessage).toHaveBeenCalledTimes(2);
    host.stop();
  });

  it("GLOBAL の trailing 時点でルームに未参加なら refresh hello を送らない", async () => {
    vi.useFakeTimers();
    const { node, rooms, emit } = mockNode();
    const host = new OffscreenHost(node, vi.fn(), rooms);
    host.publish(published);
    await host.start();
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
    host.stop();
  });
});

async function browserEntry(lockAvailable: boolean, vaultEnabled = false) {
  vi.resetModules();
  const disableVault = vi.fn();
  vi.doMock("../src/offscreen/vault-runtime", () => ({ createVaultRuntime: () => ({
    controller: { getView: () => ({ mode: vaultEnabled ? "auto" : "off" }), disable: disableVault }, dispose: vi.fn(),
  }) }));
  const warn = vi.fn();
  vi.stubGlobal("console", { ...console, warn });
  const order: string[] = [];
  const { node, rooms } = mockNode();
  const init = vi.fn(async () => { order.push("wasm"); });
  const createNode = vi.fn(async () => { order.push("node"); return node; });
  const configure = vi.fn();
  const keyMaterial = await createDidIdentity();
  const identity = vi.fn(async () => ({ ...keyMaterial, did: "did:key:dummy-public" }));
  const friendStart = vi.fn(async () => {});
  const networks: { start: typeof friendStart; stop: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn>; publish: ReturnType<typeof vi.fn>; command: ReturnType<typeof vi.fn> }[] = [];
  vi.doMock("../src/offscreen/friend-network", () => ({ FriendNetwork: class {
    setSongSharing = vi.fn();
    start = friendStart;
    stop = vi.fn();
    clear = vi.fn(async () => {});
    publish = vi.fn();
    command = vi.fn(async () => ({ ok: true }));
    constructor() { networks.push(this); }
  } }));
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); }, clear: () => stored.clear(),
  });
  let ready = false;
  const actual = await vi.importActual<typeof import("@tik-choco/mistseed")>("@tik-choco/mistseed");
  vi.doMock("@tik-choco/mistlib", () => ({ default: init }));
  vi.doMock("@tik-choco/mistseed", () => ({
    ...actual, configureNode: configure, currentNodeId: () => "dummy-transport",
    ensureSharedDidIdentity: identity,
    ensureNode: async () => {
      if (!ready) { await createNode(); ready = true; configure.mock.calls[0][0].onReady(node); }
      return node;
    },
    acquireRoom: rooms.acquire, subscribeRoom: rooms.subscribe,
  }));
  const fetchRelays = vi.fn<typeof fetch>().mockResolvedValue(Response.json(["wss://dummy.example"]));
  vi.stubGlobal("fetch", fetchRelays);
  type BrowserSender = { id: string; url?: string; tab?: object };
  type BrowserMessage = PublishMessage | FriendOffscreenRequest | GlobalRejoinRequest | NetworkDiagnosticsRequest;
  let listener: (message: BrowserMessage, sender: BrowserSender, sendResponse: (value: unknown) => void) => void = () => {};
  const respond = vi.fn();
  const receive = (message: BrowserMessage, sender: BrowserSender) => listener(message, sender, respond);
  const events = new EventTarget();
  const sendMessage = vi.fn(async (_event: OffscreenEvent) => {});
  const lock = vi.fn(async (_name: string, _options: object, callback: (lock: object | null) => Promise<void>) => {
    await callback(lockAvailable ? {} : null);
  });
  vi.stubGlobal("navigator", { locks: { request: lock } });
  vi.stubGlobal("window", events);
  vi.stubGlobal("chrome", { runtime: {
    id: "extension-id", getURL: (path: string) => `chrome-extension://extension-id/${path}`,
    sendMessage, onMessage: { addListener: (handler: typeof listener) => { listener = handler; } },
  } });
  const { boundRoomJoins } = await import("../src/offscreen/offscreen");
  const { networkDiagnostics } = await import("../src/shared/network-diagnostics");
  return { warn, fetchRelays, receive, online: () => events.dispatchEvent(new Event("online")), close: () => events.dispatchEvent(new Event("pagehide")), sendMessage, lock, init, createNode, configure, identity, friendStart, networks, node, order, respond, boundRoomJoins, disableVault, stored, networkDiagnostics };
}

describe("offscreen のブラウザー入口", () => {
  const retryDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000];

  it("一時的なリレー通知を診断に移し、接続失敗の警告を残す", async () => {
    const browser = await browserEntry(true);
    browser.networkDiagnostics.setEnabled(true);
    console.warn("WasmNostrSignaler: non-UTF-8 binary frame: invalid utf-8 sequence of 1 bytes from index 0");
    console.warn("WasmNostrSignaler: relay notice: rate limited");
    console.warn("WasmNostrSignaler: relay wss://dummy.example/private disconnected; reconnecting in 250ms");
    const failure = "WasmNostrSignaler: reconnect to wss://dummy.example failed: timeout";
    console.warn(failure);
    console.warn("Unrelated warning", 42);

    expect(browser.warn.mock.calls).toEqual([[failure], ["Unrelated warning", 42]]);
    expect(browser.networkDiagnostics.snapshot().map(entry => entry.details)).toEqual([
      { event: "ignored", reason: "invalid-relay-frame" },
      { event: "ignored", reason: "rate-limit" },
      { event: "retry", reason: "relay-disconnected" },
    ]);
    browser.close();
  });

  it("起動失敗を診断に残し、再試行まで新しい publish を待たせる", async () => {
    vi.useFakeTimers();
    const browser = await browserEntry(true);
    browser.createNode.mockRejectedValueOnce(new Error("node unavailable"));
    const sender = { id: "extension-id" };
    browser.receive({ ...published, diagnosticsEnabled: true }, sender);
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ status: "error", reason: "offscreen-start-failed" }));
    expect(browser.networkDiagnostics.snapshot()).toContainEqual(expect.objectContaining({
      level: "error", details: expect.objectContaining({ event: "initialization-failed" }),
    }));
    browser.receive({ ...published, rev: 4, diagnosticsEnabled: true }, sender);
    await vi.advanceTimersByTimeAsync(999);
    expect(browser.createNode).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(browser.createNode).toHaveBeenCalledTimes(2);
    expect(browser.init).toHaveBeenCalledOnce();
    expect(browser.configure).toHaveBeenCalledOnce();
    expect(browser.fetchRelays).toHaveBeenCalledOnce();
    browser.close();
  });

  it("終了後に失敗した入室やフレンド起動をエラーとして報告しない", async () => {
    vi.useFakeTimers();
    const browser = await browserEntry(true);
    let rejectJoin!: (error: Error) => void;
    let rejectFriend!: (error: Error) => void;
    const join = browser.node.joinRoomAsync;
    join.mockImplementationOnce(() => new Promise((_, reject) => { rejectJoin = reject; }));
    browser.friendStart.mockImplementationOnce(() => new Promise((_, reject) => { rejectFriend = reject; }));
    browser.receive({ ...published, diagnosticsEnabled: true }, { id: "extension-id" });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.friendStart).toHaveBeenCalledOnce();
    expect(join).toHaveBeenCalledOnce();
    browser.close();
    browser.sendMessage.mockClear();
    rejectJoin(new Error("join cancelled"));
    rejectFriend(new Error("friend startup cancelled"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(browser.sendMessage).not.toHaveBeenCalled();
    expect(browser.networkDiagnostics.snapshot().filter(entry => entry.level === "error")).toEqual([]);
    expect(browser.friendStart).toHaveBeenCalledOnce();
    expect(join).toHaveBeenCalledOnce();
  });

  it("公開リレーへのフォールバックが成功すると同じノードで接続を維持する", async () => {
    vi.useFakeTimers();
    const browser = await browserEntry(true);
    const localRelay = "ws://localhost:7777";
    const publicRelay = "wss://fallback.example.test";
    browser.fetchRelays.mockResolvedValueOnce(Response.json([publicRelay, localRelay]));
    // Model the SDK reporting a successful join after its loopback connection failed.
    const join = browser.node.joinRoomAsync.mockResolvedValue(undefined);
    browser.receive(published, { id: "extension-id" });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(browser.configure.mock.calls[0][0].config.signaling).toMatchObject({
      mode: "nostr_auto", nostr: { relays: [localRelay, publicRelay] },
    });
    expect(browser.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ status: "online", reason: "global-joined" }));
    expect(join).toHaveBeenCalledOnce();
    expect(browser.createNode).toHaveBeenCalledOnce();
    expect(browser.fetchRelays).toHaveBeenCalledOnce();
    browser.close();
  });

  it.each([0, 30_000])("ローカルも公開リレーも使えない場合の参加再試行を10回で止める（失敗まで %s ms）", async failureAfter => {
    vi.useFakeTimers();
    const browser = await browserEntry(true);
    browser.fetchRelays.mockResolvedValueOnce(Response.json(["ws://localhost:7777", "wss://fallback.example.test"]));
    const join = browser.node.joinRoomAsync;
    if (failureAfter) join.mockImplementation(() => new Promise(() => {}));
    else join.mockRejectedValue(new Error("no signaling relay available"));
    const sender = { id: "extension-id" };
    browser.receive(published, sender);
    await vi.advanceTimersByTimeAsync(failureAfter);
    for (const [index, delay] of retryDelays.entries()) {
      browser.online();
      browser.receive(published, sender);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(join).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1 + failureAfter);
      expect(join).toHaveBeenCalledTimes(index + 2);
    }
    browser.online();
    browser.receive(published, sender);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(join).toHaveBeenCalledTimes(11);
    const statuses = browser.sendMessage.mock.calls.map(([event]) => event).filter(event => event.type === "net-status");
    expect(statuses.at(-1)).toMatchObject({ status: "error", reason: "global-join-failed" });
    expect(browser.createNode).toHaveBeenCalledOnce();
    expect(browser.fetchRelays).toHaveBeenCalledOnce();

    join.mockResolvedValue(undefined);
    browser.receive({ target: "offscreen", type: "global-rejoin", manual: true }, sender);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(join).toHaveBeenCalledTimes(12);
    expect(browser.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ status: "online", reason: "global-joined" }));
    browser.close();
  });

  it("ノードを初期化できない場合、再配信やオンライン通知で起動の再試行上限を超えない", async () => {
    vi.useFakeTimers();
    const browser = await browserEntry(true);
    const sender = { id: "extension-id" };
    browser.createNode.mockRejectedValue(new Error("signaling unavailable on startup"));
    browser.receive(published, sender);
    await vi.advanceTimersByTimeAsync(0);
    for (const [index, delay] of retryDelays.entries()) {
      browser.receive(published, sender);
      browser.online();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(browser.createNode).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
    }
    browser.receive(published, sender);
    browser.online();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(browser.createNode).toHaveBeenCalledTimes(11);
    expect(browser.fetchRelays).toHaveBeenCalledOnce();
    browser.close();
  });

  it("runtime のみで起動時の記録設定を受け取り、background のみ診断ログを取得と消去できる", async () => {
    const browser = await browserEntry(true);
    browser.receive({ ...published, diagnosticsEnabled: true }, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.createNode).toHaveBeenCalledTimes(1));
    expect(browser.networkDiagnostics.snapshot().some(entry => entry.details.event === "initialization-start")).toBe(true);
    const request = { target: "offscreen", type: "network-diagnostics", action: "snapshot" } as const;
    browser.respond.mockClear();
    browser.receive(request, { id: "extension-id", url: "chrome-extension://extension-id/dashboard.html" });
    browser.receive(request, { id: "extension-id", url: "chrome-extension://extension-id/background.js", tab: {} });
    browser.receive(request, { id: "other-extension", url: "chrome-extension://extension-id/background.js" });
    await Promise.resolve();
    expect(browser.respond).not.toHaveBeenCalled();
    browser.receive(request, { id: "extension-id", url: "chrome-extension://extension-id/background.js" });
    await vi.waitFor(() => expect(browser.respond).toHaveBeenCalledWith({ entries: expect.any(Array) }));
    expect(browser.respond.mock.calls.at(-1)?.[0].entries.length).toBeGreaterThan(0);
    browser.receive({ ...request, action: "clear" }, { id: "extension-id", url: "chrome-extension://extension-id/background.js" });
    await vi.waitFor(() => expect(browser.respond).toHaveBeenLastCalledWith({ entries: [] }));
    browser.close();
  });

  it("background から記録を無効にするとログを消去し、再有効化まで記録しない", async () => {
    const browser = await browserEntry(true);
    browser.receive({ ...published, diagnosticsEnabled: true }, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.createNode).toHaveBeenCalledTimes(1));
    const sender = { id: "extension-id", url: "chrome-extension://extension-id/background.js" };
    browser.receive({ target: "offscreen", type: "network-diagnostics", action: "recording", enabled: false }, sender);
    expect(browser.networkDiagnostics.enabled).toBe(false);
    expect(browser.networkDiagnostics.snapshot()).toEqual([]);
    const disabledCallback = vi.fn(() => ({ event: "joined", room: "GLOBAL" }));
    browser.networkDiagnostics.record("p2p", "info", disabledCallback);
    expect(disabledCallback).not.toHaveBeenCalled();
    expect(browser.networkDiagnostics.snapshot()).toEqual([]);
    browser.receive({ target: "offscreen", type: "network-diagnostics", action: "recording", enabled: true }, sender);
    expect(browser.networkDiagnostics.enabled).toBe(true);
    browser.networkDiagnostics.record("p2p", "info", () => ({ event: "joined", room: "GLOBAL" }));
    expect(browser.networkDiagnostics.snapshot()).toHaveLength(1);
    browser.receive(published, { id: "extension-id" });
    expect(browser.networkDiagnostics.enabled).toBe(false);
    expect(browser.networkDiagnostics.snapshot()).toEqual([]);
    browser.close();
  });

  it("全消去は有効な保管庫を停止し、自動復元を防ぐ", async () => {
    const browser = await browserEntry(true, true);
    for (const key of ["tc-jukebox-did-identity-v1", "tc-jukebox:friends:v1", "dummy-invite", "dummy-vault-config", "dummy-vault-code"]) browser.stored.set(key, "dummy-value");
    browser.receive({ target: "offscreen", type: "friend-clear", nodeId: published.nodeId }, { id: "extension-id" });
    expect(browser.disableVault).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(browser.respond).toHaveBeenCalledWith({ ok: true }));
    expect(browser.stored.size).toBe(0);
    expect(browser.createNode).not.toHaveBeenCalled();
    browser.close();
  });

  it("通信中の全消去はフレンドへ bye の機会を与えて停止し、送信を再開しない", async () => {
    const browser = await browserEntry(true, true);
    browser.receive(published, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.friendStart).toHaveBeenCalledOnce());
    browser.stored.set("dummy-private-state", "dummy-value");
    browser.respond.mockClear();
    browser.receive({ target: "offscreen", type: "friend-clear", nodeId: published.nodeId }, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.respond).toHaveBeenCalledWith({ ok: true }));
    expect(browser.disableVault).toHaveBeenCalledOnce();
    expect(browser.networks[0].clear).toHaveBeenCalledOnce();
    expect(browser.networks[0].stop).toHaveBeenCalled();
    expect(browser.stored.size).toBe(0);
    browser.node.sendMessage.mockClear();
    browser.receive(published, { id: "extension-id" });
    expect(browser.node.sendMessage).not.toHaveBeenCalled();
    browser.close();
  });

  it("明示 WASM 初期化後にノードを一度だけ作り、文書の寿命までロックを保持する", async () => {
    const browser = await browserEntry(true);
    expect(browser.sendMessage).toHaveBeenCalledWith({ target: "background", type: "offscreen-ready" });
    browser.receive(published, { id: "別の拡張機能" });
    expect(browser.respond).not.toHaveBeenCalled();
    browser.receive(published, { id: "extension-id" });
    expect(browser.respond).toHaveBeenCalledWith({ ok: true });
    browser.receive({ ...published, rev: 4 }, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.createNode).toHaveBeenCalledTimes(1));
    expect(browser.init).toHaveBeenCalledWith({ module_or_path: "chrome-extension://extension-id/mistlib_wasm_bg.wasm" });
    expect(browser.order).toEqual(["wasm", "node"]);
    expect(browser.lock).toHaveBeenCalledWith("tc-jukebox-mist-node", { ifAvailable: true }, expect.any(Function));
    expect(browser.configure).toHaveBeenCalledWith(expect.objectContaining({ app: "tc-jukebox", config: expect.objectContaining({ aoiRange: 45 }) }));
    browser.close();
  });

  it("ロックを取れないとノードを作らず error を返す", async () => {
    const browser = await browserEntry(false);
    browser.receive(published, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.sendMessage).toHaveBeenCalledWith({ target: "background", type: "net-status", status: "error", reason: "lock-unavailable", nodeId: "local" }));
    expect(browser.init).not.toHaveBeenCalled();
    expect(browser.createNode).not.toHaveBeenCalled();
    browser.close();
  });

  it("background には公開 DID だけを通知し秘密鍵を渡さない", async () => {
    const browser = await browserEntry(true);
    browser.receive(published, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.sendMessage).toHaveBeenCalledWith({
      target: "background", type: "offscreen-identity", did: "did:key:dummy-public", nodeId: "local",
    }));
    expect(browser.identity).toHaveBeenCalledExactlyOnceWith({
      app: "tc-jukebox", storage: expect.objectContaining({ setItem: expect.any(Function) }),
    });
    expect(JSON.stringify(browser.sendMessage.mock.calls)).not.toContain((await browser.identity.mock.results[0].value).privateKeyPkcs8);
    expect(JSON.stringify(browser.sendMessage.mock.calls)).not.toContain("privateKey");
    browser.close();
  });

  it("DID の生成に失敗しても GLOBAL の接続を続行する", async () => {
    const browser = await browserEntry(true);
    browser.identity.mockRejectedValueOnce(new Error("Ed25519 unavailable"));
    browser.receive(published, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.sendMessage).toHaveBeenCalledWith({
      target: "background", type: "net-status", status: "online", reason: "global-joined", nodeId: "local",
    }));
    expect(browser.sendMessage.mock.calls.some(([event]) => event.type === "offscreen-identity")).toBe(false);
    browser.close();
  });

  it("DID 失敗を通知して操作へ即時に返し、5秒後に再試行して復旧する", async () => {
    const browser = await browserEntry(true);
    vi.useFakeTimers();
    browser.identity.mockRejectedValueOnce(new Error("dummy storage failure"));
    browser.receive(published, { id: "extension-id" });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.sendMessage).toHaveBeenCalledWith({ target: "background", type: "friend-status", status: "error", nodeId: "local" });
    expect(browser.sendMessage).toHaveBeenCalledWith({ target: "background", type: "net-status", status: "online", reason: "global-joined", nodeId: "local" });
    browser.respond.mockClear();
    browser.receive({ target: "offscreen", type: "friend-command", nodeId: "local", command: { type: "create", name: "dummy" } }, { id: "extension-id" });
    expect(browser.respond).toHaveBeenCalledWith({ ok: false, errorCode: "friendsRetrying", error: "friendsRetrying" });
    await vi.advanceTimersByTimeAsync(4999);
    expect(browser.identity).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(browser.identity).toHaveBeenCalledTimes(2);
    expect(browser.sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "friend-status", status: "ready", nodeId: "local" });
    browser.close();
  });

  it("開始待ちの操作を失敗で解決し、失敗ネットワークを停止してから作り直す", async () => {
    const browser = await browserEntry(true);
    vi.useFakeTimers();
    let fail: (error: Error) => void = () => {};
    browser.friendStart.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
    browser.receive(published, { id: "extension-id" });
    await vi.advanceTimersByTimeAsync(0);
    browser.respond.mockClear();
    browser.receive({ target: "offscreen", type: "friend-command", nodeId: "local", command: { type: "create", name: "dummy" } }, { id: "extension-id" });
    fail(new Error("dummy startup failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.respond).toHaveBeenCalledExactlyOnceWith({ ok: false, errorCode: "friendsConnectionUnavailable", error: "friendsConnectionUnavailable" });
    expect(browser.networks[0].stop).toHaveBeenCalledTimes(1);
    expect(browser.networks[0].command).not.toHaveBeenCalled();
    browser.friendStart.mockImplementationOnce(async () => { expect(browser.networks[0].stop).toHaveBeenCalledTimes(1); });
    await vi.advanceTimersByTimeAsync(5000);
    expect(browser.networks).toHaveLength(2);
    expect(browser.sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "friend-status", status: "ready", nodeId: "local" });
    browser.close();
  });

  it("フレンド起動の再試行を10回、間隔を5分までに制限する", async () => {
    const browser = await browserEntry(true);
    vi.useFakeTimers();
    browser.identity.mockRejectedValue(new Error("dummy unavailable"));
    browser.receive(published, { id: "extension-id" });
    await vi.advanceTimersByTimeAsync(0);
    for (const delay of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000, 300000, 300000]) {
      const calls = browser.identity.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(browser.identity).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(browser.identity).toHaveBeenCalledTimes(calls + 1);
    }
    await vi.advanceTimersByTimeAsync(600000);
    expect(browser.identity).toHaveBeenCalledTimes(11);
    const statuses = browser.sendMessage.mock.calls.map(([event]) => event).filter(event => event.type === "friend-status");
    expect(statuses.at(-1)).toMatchObject({ status: "unavailable" });
    browser.close();
  });

  it("通常版で共通名前空間と nostr_auto を使い、許可されたループバックを先頭に渡す", async () => {
    const browser = await browserEntry(true);
    browser.fetchRelays.mockResolvedValueOnce(Response.json([
      "wss://dummy.example", "ws://insecure.example", "ws://localhost:7777",
    ]));
    browser.receive({ ...published, diagnosticsEnabled: true }, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.configure).toHaveBeenCalledTimes(1));
    const { signaling } = browser.configure.mock.calls[0][0].config;
    expect(signaling).toEqual({ mode: "nostr_auto", nostr: {
      relays: ["ws://localhost:7777", "wss://dummy.example"], discoveryKind: 25049, messageKind: 25050,
      ttlSeconds: 600, inviteSalt: "tik-choco-v1", inviteCode: "tik-choco-public-v1",
    } });
    expect(browser.networkDiagnostics.snapshot()).toContainEqual(expect.objectContaining({
      kind: "p2p", details: { event: "signaling-start", reason: "nostr-auto", count: 2 },
    }));
    browser.close();
  });

  it("リレー一覧の取得に失敗すると nostr_auto に内蔵リレーを渡す", async () => {
    const browser = await browserEntry(true);
    browser.fetchRelays.mockRejectedValueOnce(new Error("network error"));
    browser.receive(published, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.configure).toHaveBeenCalledTimes(1));
    const { signaling } = browser.configure.mock.calls[0][0].config;
    expect(signaling).toEqual({ mode: "nostr_auto", nostr: {
      relays: ["wss://nostr.fediverse.jp", "wss://relay-jp.nostr.wirednet.jp", "wss://relay.primal.net"],
      discoveryKind: 25049, messageKind: 25050,
      ttlSeconds: 600, inviteSalt: "tik-choco-v1", inviteCode: "tik-choco-public-v1",
    } });
    browser.close();
  });

  it("SDK の参加リースを30秒で失敗させ、遅い完了が新しい参加を破棄しない", async () => {
    const browser = await browserEntry(true);
    vi.useFakeTimers();
    let finish: () => void = () => {};
    const join = vi.fn(async (_room: string) => {});
    join.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const node = { joinRoomAsync: join, leaveRoom: vi.fn() };
    browser.boundRoomJoins(node);
    browser.boundRoomJoins(node);
    const pending = node.joinRoomAsync("dummy-room");
    const rejected = expect(pending).rejects.toThrow("errRoomJoinTimeout");
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    await node.joinRoomAsync("dummy-room");
    finish();
    await Promise.resolve();
    expect(node.leaveRoom).not.toHaveBeenCalled();
    expect(join).toHaveBeenCalledTimes(2);
    browser.close();
  });
});
