import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bytesToBase64,
  chunkBase64,
  decode,
  encode,
  EVENT_PEER_CONNECTED,
  EVENT_PEER_DISCONNECTED,
  EVENT_RAW,
  MistaiError,
  OAI_CHUNK_SIZE,
} from "@tik-choco/mistai";
import type { MistNodeLike } from "@tik-choco/mistai";
import { createCompositionOaiTunnel } from "../src/offscreen/ai-composition-oai-tunnel";

const ROOM = "dummy-ai-room";

function fakeNodeFactory() {
  let handler: ((type: number, fromId: string, payload: unknown, roomId?: string) => void) | undefined;
  const node: MistNodeLike = {
    init: vi.fn(async () => {}),
    onEvent: vi.fn(cb => { handler = cb; }),
    joinRoom: vi.fn(async () => {}),
    leaveRoom: vi.fn(),
    sendMessage: vi.fn(),
  };
  const createNode = vi.fn(() => node);
  const emit = (type: number, from = "peer-1", payload: unknown = "", roomId = ROOM) => {
    handler?.(type, from, payload, roomId);
  };
  const emitHello = (from: string, hello: Record<string, unknown>) => {
    emit(EVENT_RAW, from, JSON.stringify({ v: 1, type: "provider_hello", ...hello }));
  };
  const sentMessages = () => vi.mocked(node.sendMessage).mock.calls.map(([to, raw, , room]) => ({
    to,
    room,
    msg: decode(raw) as unknown as Record<string, unknown>,
  }));
  return { node, createNode, emit, emitHello, sentMessages };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Composition OAI tunnel", () => {
  it("preserves arbitrary binary bytes across multi-chunk and padded base64 responses", async () => {
    const { createNode, emit, emitHello, sentMessages } = fakeNodeFactory();
    const tunnel = createCompositionOaiTunnel({ createNode, discoverySettleMs: 0 });
    const binary = new Uint8Array(20_000);
    for (let i = 0; i < binary.length; i++) binary[i] = i & 0xff;

    const pending = tunnel.request(ROOM, {
      path: "/music/job-1/content?range=0-8388607",
      method: "GET",
      contentType: "application/json",
      responseType: "bytes",
    });
    await vi.waitFor(() => expect(sentMessages().some(c => c.msg?.type === "consumer_hello")).toBe(true));
    emitHello("peer-music", { services: ["chat", "oai"], models: ["ace-step-1.5-turbo"] });
    await vi.waitFor(() => expect(sentMessages().some(c => c.msg?.type === "oai_request")).toBe(true));
    const req = sentMessages().find(c => c.msg?.type === "oai_request")!.msg;
    expect(req.method).toBe("GET");

    const chunks = chunkBase64(bytesToBase64(binary), OAI_CHUNK_SIZE);
    expect(chunks.length).toBeGreaterThan(1);
    for (let seq = chunks.length - 1; seq >= 0; seq--) {
      emit(EVENT_RAW, "peer-music", encode({
        v: 1,
        type: "oai_response",
        id: String(req.id),
        seq,
        last: seq === chunks.length - 1,
        data: chunks[seq],
        ...(seq === 0 ? { status: 206, contentType: "audio/mpeg" } : {}),
      }));
    }
    const res = await pending;
    expect(res.status).toBe(206);
    expect(res.contentType).toBe("audio/mpeg");
    expect(res.providerId).toBe("peer-music");
    expect(res.bytes).toEqual(binary);

    // Independently padded per-chunk base64 reassembly.
    const pendingPadded = tunnel.request(ROOM, {
      path: "/music/job-2/content?range=0-8388607",
      method: "GET",
      contentType: "application/json",
      providerId: "peer-music",
      responseType: "bytes",
    });
    await vi.waitFor(() => expect(sentMessages().filter(c => c.msg?.type === "oai_request")).toHaveLength(2));
    const req2 = sentMessages().filter(c => c.msg?.type === "oai_request").at(-1)!.msg;
    emit(EVENT_RAW, "peer-music", encode({
      v: 1, type: "oai_response", id: String(req2.id), seq: 0, last: false,
      data: bytesToBase64(Uint8Array.from([0xff, 0xfe])), status: 206, contentType: "audio/wav",
    }));
    emit(EVENT_RAW, "peer-music", encode({
      v: 1, type: "oai_response", id: String(req2.id), seq: 1, last: true,
      data: bytesToBase64(Uint8Array.from([0x80, 0x00, 0x01])),
    }));
    expect((await pendingPadded).bytes).toEqual(Uint8Array.from([0xff, 0xfe, 0x80, 0x00, 0x01]));
    tunnel.disconnect();
  });

  it("routes by model, waits past non-matching peers, and pins providerId", async () => {
    const { createNode, emit, emitHello, sentMessages } = fakeNodeFactory();
    const tunnel = createCompositionOaiTunnel({ createNode, discoverySettleMs: 0 });
    const reqPromise = tunnel.request(ROOM, {
      path: "/music",
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({ model: "ace-step-1.5-turbo", prompt: "ambient" }),
    });
    await vi.waitFor(() => expect(sentMessages().some(c => c.msg?.type === "consumer_hello")).toBe(true));

    // A peer that explicitly advertises only chat models must NOT receive ace-step-1.5-turbo.
    emitHello("peer-chat", { services: ["chat", "oai"], models: ["llama-3"] });
    // An empty shared-models list is explicit too: it must not resolve the wait or become the pinned peer.
    emitHello("peer-empty", { services: ["oai"], models: [] });
    expect(sentMessages().some(c => c.msg?.type === "oai_request")).toBe(false);

    // Matching music provider arrives -> request goes specifically to peer-music.
    emitHello("peer-music", {
      services: ["chat", "oai"],
      models: ["ace-step-1.5-turbo"],
      modelInfo: { "ace-step-1.5-turbo": { kind: "music" } },
    });
    await vi.waitFor(() => expect(sentMessages().some(c => c.msg?.type === "oai_request")).toBe(true));
    const sent = sentMessages().find(c => c.msg?.type === "oai_request")!;
    expect(sent.to).toBe("peer-music");

    // Ignore spoofed response from peer-chat.
    emit(EVENT_RAW, "peer-chat", encode({
      v: 1, type: "oai_response", id: String(sent.msg.id), seq: 0, last: true, data: btoa("spoof"), status: 200,
    }));
    emit(EVENT_RAW, "peer-music", encode({
      v: 1, type: "oai_response", id: String(sent.msg.id), seq: 0, last: true,
      data: btoa(JSON.stringify({ id: "music_1", status: "queued" })), status: 202, contentType: "application/json",
    }));
    const res = await reqPromise;
    expect(res.providerId).toBe("peer-music");

    // Pinned DELETE fails cleanly with MistaiError PROVIDER_DISCONNECTED when pinned peer leaves.
    emit(EVENT_PEER_DISCONNECTED, "peer-music");
    await expect(tunnel.request(ROOM, {
      path: "/music/music_1",
      method: "DELETE",
      contentType: "application/json",
      providerId: "peer-music",
    })).rejects.toSatisfy((error: unknown) =>
      error instanceof MistaiError && error.code === "PROVIDER_DISCONNECTED");
    tunnel.disconnect();
  });

  it("merges models and modelInfo across oai peers during discover and ignores non-oai peers", async () => {
    vi.useFakeTimers();
    const { createNode, emitHello, sentMessages } = fakeNodeFactory();
    const tunnel = createCompositionOaiTunnel({ createNode, discoverySettleMs: 500 });
    const discovery = tunnel.discover(ROOM);
    await vi.waitFor(() => expect(sentMessages().some(c => c.msg?.type === "consumer_hello")).toBe(true));

    emitHello("peer-no-oai", { services: ["chat"], models: ["ignored-chat"], modelInfo: { "ignored-chat": { kind: "music" } } });
    emitHello("peer-a", {
      services: ["chat", "oai"],
      models: ["ace-step-1.5-turbo", "chat-a"],
      modelInfo: { "ace-step-1.5-turbo": { kind: "music" }, "chat-a": { kind: "chat" } },
    });
    emitHello("peer-b", {
      services: ["oai"],
      models: ["heartmula-oss-3b", "ace-step-1.5-turbo"],
      modelInfo: { "heartmula-oss-3b": { kind: "music", metered: true }, "ace-step-1.5-turbo": { metered: true } },
    });
    await vi.advanceTimersByTimeAsync(500);
    const catalog = await discovery;
    expect(catalog).toEqual({
      hasExplicitModels: true,
      models: ["ace-step-1.5-turbo", "chat-a", "heartmula-oss-3b"],
      modelInfo: {
        "ace-step-1.5-turbo": { kind: "music", metered: true },
        "chat-a": { kind: "chat" },
        "heartmula-oss-3b": { kind: "music", metered: true },
      },
    });
    tunnel.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("redacts remote oai_error messages, solicits newly connected peers, and leaves room on disconnect", async () => {
    const { node, createNode, emit, emitHello, sentMessages } = fakeNodeFactory();
    const tunnel = createCompositionOaiTunnel({ createNode, discoverySettleMs: 0 });
    const reqPromise = tunnel.request(ROOM, {
      path: "/music",
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({ model: "ace-step-1.5-turbo", prompt: "test" }),
    });
    await vi.waitFor(() => expect(sentMessages().some(c => c.msg?.type === "consumer_hello")).toBe(true));
    emit(EVENT_PEER_CONNECTED, "peer-late");
    expect(sentMessages().some(c => c.to === "peer-late" && c.msg?.type === "consumer_hello")).toBe(true);
    emitHello("peer-late", { services: ["oai"] });
    await vi.waitFor(() => expect(sentMessages().some(c => c.to === "peer-late" && c.msg?.type === "oai_request")).toBe(true));
    const req = sentMessages().find(c => c.to === "peer-late" && c.msg?.type === "oai_request")!.msg;

    emit(EVENT_RAW, "peer-late", encode({
      v: 1, type: "oai_error", id: String(req.id), code: "unsupported_path", message: "https://secret-upstream/internal-key",
    }));
    await expect(reqPromise).rejects.toSatisfy((error: unknown) =>
      error instanceof MistaiError
      && error.code === "REMOTE_ERROR"
      && error.details?.code === "unsupported_path"
      && error.message === "");

    const pendingLost = tunnel.request(ROOM, {
      path: "/music", method: "POST", contentType: "application/json", providerId: "peer-late",
    });
    await vi.waitFor(() => expect(sentMessages().filter(c => c.msg?.type === "oai_request")).toHaveLength(2));
    tunnel.disconnect();
    await expect(pendingLost).rejects.toSatisfy((error: unknown) =>
      error instanceof MistaiError && error.code === "PROVIDER_DISCONNECTED");
    expect(node.leaveRoom).toHaveBeenCalled();
  });
});
