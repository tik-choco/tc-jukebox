import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_AOI_ENTERED, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from "@tik-choco/mistlib-web";
import { FEATURE_DIM, JUKEBOX_ROOM_ID, PEER_TTL_MS } from "../src/core/constants";
import type { OffscreenEvent, PublishMessage } from "../src/shared/messages";
import { OffscreenHost, retryDelay } from "../src/offscreen/host";
import type { NodeTransport } from "../src/offscreen/host";
import { fitSharedTracks, ProtocolHost } from "../src/offscreen/protocol";

const published: PublishMessage = {
  target: "offscreen", type: "publish", nodeId: "local", name: "自分", rev: 3,
  profile: { vector: Array(FEATURE_DIM).fill(0), position: [0.2, -0.3, 0.4] },
  tracks: [{ track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: ["rock"] }, rating: 1 }],
};
const hello = (rev = 5) => JSON.stringify({ t: "hello", v: 1, name: "相手", profile: published.profile, rev, count: 1 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock("@tik-choco/mistlib");
  vi.doUnmock("@tik-choco/mistlib-web");
});

describe("offscreen のプロトコル", () => {
  it("同じ版の list 返信をピアごとに 30 秒間制限する", () => {
    let now = 0;
    const send = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, vi.fn(), () => now);
    const request = JSON.stringify({ t: "list-req", v: 1 });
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
    const request = JSON.stringify({ t: "list-req", v: 1 });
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
    host.receive("peer", JSON.stringify({ t: "list-req", v: 1 }));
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
    expect(eventsB.map(event => event.type)).toEqual(["peer-hello", "peer-list", "peer-hello"]);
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
    host.receive("peer", JSON.stringify({ t: "list", v: 1, rev: 5, tracks: published.tracks }));
    send.mockClear();
    host.receive("peer", hello());
    expect(send).not.toHaveBeenCalled();
    host.receive("peer", hello(6));
    expect(send).toHaveBeenCalledTimes(1);
    now = PEER_TTL_MS;
    host.receive("peer", hello());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("壊れたデータ・別バージョン・hello のない list を転送しない", () => {
    const notify = vi.fn();
    const host = new ProtocolHost({ sendMessage: vi.fn(), updatePosition: vi.fn() }, notify);
    host.receive("peer", "not json");
    host.receive("peer", JSON.stringify({ t: "hello", v: 999 }));
    host.receive("peer", JSON.stringify({ t: "list", v: 1, rev: 5, tracks: published.tracks }));
    expect(notify).not.toHaveBeenCalled();
    host.receive("peer", hello());
    host.receive("peer", JSON.stringify({ t: "list", v: 1, rev: 5, tracks: [
      { track: { ...published.tracks[0].track, artwork: "https://evil.example/image" }, rating: 9 },
    ] }));
    expect(notify.mock.calls.at(-1)?.[0].tracks[0]).toMatchObject({ rating: 1, track: { artwork: undefined } });
  });
});

function mockNode() {
  let event: Parameters<NodeTransport["onEvent"]>[0] = () => {};
  const node: NodeTransport = {
    init: vi.fn(async () => {}), joinRoomAsync: vi.fn(async () => {}), leaveRoom: vi.fn(),
    onEvent: handler => { event = handler; }, sendMessage: vi.fn(), updatePosition: vi.fn(),
  };
  return { node, emit: (type: number, from = "peer", payload: unknown = new Uint8Array(), room = JUKEBOX_ROOM_ID) => event(type, from, payload, room) };
}

describe("offscreen の接続管理", () => {
  it("ピア離脱と全切断後の再接続では list 返信の制限を解除する", async () => {
    vi.useFakeTimers();
    const { node, emit } = mockNode();
    const host = new OffscreenHost(node, vi.fn());
    host.publish(published);
    await host.start();
    const request = JSON.stringify({ t: "list-req", v: 1 });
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
    const { node, emit } = mockNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify);
    host.publish(published);
    await host.start();
    expect(node.sendMessage).toHaveBeenCalledTimes(1);
    emit(EVENT_PEER_CONNECTED);
    expect(node.sendMessage).toHaveBeenLastCalledWith("peer", expect.any(String), 0, JUKEBOX_ROOM_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "online" });
    host.publish({ ...published, rev: 4 });
    expect(node.sendMessage).toHaveBeenCalledTimes(4);
    host.stop();
  });

  it("別ルームを無視し、AOI と全切断イベントを background に送る", async () => {
    vi.useFakeTimers();
    const { node, emit } = mockNode();
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify);
    await host.start();
    notify.mockClear();
    emit(EVENT_RAW, "peer", hello(), "別ルーム");
    emit(EVENT_AOI_ENTERED, "peer", undefined, "別ルーム");
    expect(notify).not.toHaveBeenCalled();
    emit(EVENT_AOI_ENTERED);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "peer-aoi", id: "peer", nearby: true });
    emit(EVENT_ALL_CONNECTIONS_LOST, "", undefined, "");
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "offline" });
    host.stop();
  });

  it("30 秒で参加を打ち切り、指数バックオフで同じノードを再試行する", async () => {
    vi.useFakeTimers();
    const { node } = mockNode();
    vi.mocked(node.joinRoomAsync).mockImplementationOnce(() => new Promise(() => {}));
    const notify = vi.fn();
    const host = new OffscreenHost(node, notify);
    const start = host.start();
    await vi.advanceTimersByTimeAsync(30_000);
    await start;
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "error" });
    expect(node.leaveRoom).toHaveBeenCalledWith(JUKEBOX_ROOM_ID);
    await vi.advanceTimersByTimeAsync(1000);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(2);
    expect(node.init).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith({ target: "background", type: "net-status", status: "online" });
    expect([0, 1, 2, 8, 9, 20].map(retryDelay)).toEqual([1000, 2000, 4000, 256000, 300000, 300000]);
    host.stop();
  });

  it("初期化失敗から再初期化して復旧する", async () => {
    vi.useFakeTimers();
    const { node } = mockNode();
    vi.mocked(node.init).mockRejectedValueOnce(new Error("初期化失敗"));
    const host = new OffscreenHost(node, vi.fn());
    await host.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(node.init).toHaveBeenCalledTimes(2);
    expect(node.joinRoomAsync).toHaveBeenCalledTimes(1);
    host.stop();
  });
});

async function browserEntry(lockAvailable: boolean) {
  vi.resetModules();
  const order: string[] = [];
  const { node } = mockNode();
  const init = vi.fn(async () => { order.push("wasm"); });
  const createNode = vi.fn(function () { order.push("node"); return node; });
  vi.doMock("@tik-choco/mistlib", () => ({ default: init }));
  vi.doMock("@tik-choco/mistlib-web", async importOriginal => ({
    ...await importOriginal<object>(), MistNode: createNode,
  }));
  let listener: (message: PublishMessage, sender: { id: string }, sendResponse: (value: unknown) => void) => void = () => {};
  const respond = vi.fn();
  const receive = (message: PublishMessage, sender: { id: string }) => listener(message, sender, respond);
  let close: () => void = () => {};
  const sendMessage = vi.fn(async () => {});
  const lock = vi.fn(async (_name: string, _options: object, callback: (lock: object | null) => Promise<void>) => {
    await callback(lockAvailable ? {} : null);
  });
  vi.stubGlobal("navigator", { locks: { request: lock } });
  vi.stubGlobal("window", { addEventListener: (_name: string, handler: () => void) => { close = handler; } });
  vi.stubGlobal("chrome", { runtime: {
    id: "extension-id", getURL: (path: string) => `chrome-extension://extension-id/${path}`,
    sendMessage, onMessage: { addListener: (handler: typeof listener) => { listener = handler; } },
  } });
  await import("../src/offscreen/offscreen");
  return { receive, close: () => close(), sendMessage, lock, init, createNode, order, respond };
}

describe("offscreen のブラウザー入口", () => {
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
    expect(browser.createNode).toHaveBeenCalledWith("local", expect.objectContaining({ aoiRange: 45 }));
    browser.close();
  });

  it("ロックを取れないとノードを作らず error を返す", async () => {
    const browser = await browserEntry(false);
    browser.receive(published, { id: "extension-id" });
    await vi.waitFor(() => expect(browser.sendMessage).toHaveBeenCalledWith({ target: "background", type: "net-status", status: "error", nodeId: "local" }));
    expect(browser.init).not.toHaveBeenCalled();
    expect(browser.createNode).not.toHaveBeenCalled();
  });
});
