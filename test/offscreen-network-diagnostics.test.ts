import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_OVERLAY, EVENT_NEIGHBORS, EVENT_NODE_POSITION_UPDATED, EVENT_AOI_NODES, EVENT_PEER_CONNECTED,
  EVENT_ALL_CONNECTIONS_LOST } from "@tik-choco/mistlib-web";
import { PROTOCOL_VERSION } from "../src/core/constants";
import { networkDiagnostics } from "../src/shared/network-diagnostics";
import { recordRoomEvent, recordWire } from "../src/offscreen/network-diagnostics";

afterEach(() => {
  networkDiagnostics.setEnabled(false);
  networkDiagnostics.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("offscreen network diagnostics", () => {
  it("disabled wire recording does not parse envelopes or encode bytes", () => {
    const parse = vi.spyOn(JSON, "parse");
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    recordWire("GLOBAL", "dummy-peer", "receive", "untrusted wire input");
    expect(parse).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
    expect(networkDiagnostics.snapshot()).toEqual([]);
  });

  it("records envelope metadata and hashed peers without message bodies", () => {
    networkDiagnostics.setEnabled(true);
    networkDiagnostics.setSource("offscreen");
    const payload = JSON.stringify({ t: "list", v: PROTOCOL_VERSION, tracks: [{ title: "dummy song", artist: "dummy artist" }], token: "dummy-token" });
    recordWire("GLOBAL", "dummy-peer", "receive", payload);
    expect(networkDiagnostics.snapshot()[0]).toMatchObject({ source: "offscreen", kind: "wire", details: {
      event: "receive", room: "GLOBAL", messageType: "list", direction: "receive", bytes: new TextEncoder().encode(payload).byteLength,
    } });
    const serialized = JSON.stringify(networkDiagnostics.snapshot());
    for (const secret of ["dummy-peer", "dummy song", "dummy artist", "dummy-token"]) expect(serialized).not.toContain(secret);
    expect(networkDiagnostics.snapshot()[0].details.peer).toMatch(/^[0-9a-f]{8}$/);
  });

  it("distinguishes rejected version, length and format envelopes", () => {
    networkDiagnostics.setEnabled(true);
    recordWire("GLOBAL", "dummy-peer", "receive", JSON.stringify({ t: "hello", v: -1 }), "format");
    recordWire("pair", "dummy-peer", "receive", "x".repeat(65_537), "format");
    recordWire("GLOBAL", "dummy-peer", "receive", "{", "format");
    expect(networkDiagnostics.snapshot().map(entry => entry.details.reason)).toEqual(["version", "length", "format"]);
  });

  it("records encrypted friend envelope size with the authenticated message type", () => {
    networkDiagnostics.setEnabled(true);
    const sealed = JSON.stringify({ t: "friend-sealed", v: 1, data: "dummy-ciphertext" });
    recordWire("pair", "dummy-peer", "send", sealed, undefined, "friend-hello");
    expect(networkDiagnostics.snapshot()[0].details).toMatchObject({ messageType: "friend-hello", bytes: sealed.length });
    expect(JSON.stringify(networkDiagnostics.snapshot())).not.toContain("dummy-ciphertext");
  });

  it("reuses decoded message types without parsing wire bytes again", () => {
    networkDiagnostics.setEnabled(true);
    const payload = new TextEncoder().encode(JSON.stringify({ v: 1, type: "llm_request", prompt: "非公開" }));
    const parse = vi.spyOn(JSON, "parse");
    recordWire("AI", "dummy-peer", "send", payload, undefined, "llm_request");
    expect(parse).not.toHaveBeenCalled();
    expect(networkDiagnostics.snapshot()[0].details).toMatchObject({
      event: "send", messageType: "llm_request", bytes: payload.byteLength,
    });
    expect(JSON.stringify(networkDiagnostics.snapshot())).not.toContain("非公開");
  });

  it("preserves UTF-8 byte counts across text and byte transports", () => {
    networkDiagnostics.setEnabled(true);
    const payload = JSON.stringify({ v: 1, type: "llm_request", prompt: "曲を推薦" });
    const bytes = new TextEncoder().encode(payload);
    recordWire("AI", "dummy-peer", "send", payload, undefined, "llm_request");
    recordWire("AI", "dummy-peer", "send", bytes, undefined, "llm_request");
    expect(networkDiagnostics.snapshot().map(entry => entry.details.bytes)).toEqual([bytes.byteLength, bytes.byteLength]);
  });

  it("records topology events without external payloads", () => {
    vi.useFakeTimers();
    networkDiagnostics.setEnabled(true);
    for (const type of [EVENT_OVERLAY, EVENT_NEIGHBORS, EVENT_NODE_POSITION_UPDATED, EVENT_AOI_NODES]) {
      recordRoomEvent("pair", type, "dummy-peer", { body: "private-topology" });
    }
    recordRoomEvent("pair", EVENT_NEIGHBORS, "", null);
    expect(networkDiagnostics.snapshot().map(entry => [entry.details.event, entry.details.room, entry.details.kind])).toEqual([
      ["topology", "pair", "overlay"], ["topology", "pair", "neighbors"], ["topology", "pair", "position"],
      ["topology", "pair", "aoi-nodes"], ["topology", "pair", "refresh"],
    ]);
    expect(networkDiagnostics.snapshot()[0].details.peer).toMatch(/^[0-9a-f]{8}$/);
    expect(JSON.stringify(networkDiagnostics.snapshot())).not.toMatch(/dummy-peer|private-topology/);
  });

  it("recognizes only empty-peer null neighbors as refresh", () => {
    vi.useFakeTimers();
    networkDiagnostics.setEnabled(true);
    recordRoomEvent("AI", EVENT_NEIGHBORS, "dummy-peer", null);
    recordRoomEvent("GLOBAL", EVENT_NEIGHBORS, "", {});
    recordRoomEvent("pair", EVENT_NEIGHBORS, "", undefined);
    recordRoomEvent("invite", EVENT_OVERLAY, "", null);
    recordRoomEvent("AI", EVENT_NEIGHBORS, "", null);
    expect(networkDiagnostics.snapshot().map(entry => entry.details.kind)).toEqual(["neighbors", "neighbors", "neighbors", "overlay", "refresh"]);
  });

  it("coalesces topology logs per room and kind and reports suppressed counts", () => {
    vi.useFakeTimers();
    networkDiagnostics.setEnabled(true);
    const refresh = () => recordRoomEvent("AI", EVENT_NEIGHBORS, "", null);
    refresh();
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(1_000);
      refresh();
    }
    recordRoomEvent("GLOBAL", EVENT_NEIGHBORS, "", null);
    recordRoomEvent("AI", EVENT_OVERLAY, "");
    for (let i = 0; i < 2; i++) {
      recordRoomEvent("AI", EVENT_PEER_CONNECTED, "dummy-peer");
      recordRoomEvent("AI", EVENT_ALL_CONNECTIONS_LOST, "");
    }
    expect(networkDiagnostics.snapshot().map(entry => entry.details.event)).toEqual([
      "topology", "topology", "topology", "peer-connected", "all-connections-lost", "peer-connected", "all-connections-lost",
    ]);
    vi.advanceTimersByTime(999);
    refresh();
    expect(networkDiagnostics.snapshot()).toHaveLength(7);
    vi.advanceTimersByTime(1);
    refresh();
    expect(networkDiagnostics.snapshot().at(-1)?.details).toEqual({ event: "topology", room: "AI", kind: "refresh", suppressed: 5 });
    vi.advanceTimersByTime(5_000);
    refresh();
    expect(networkDiagnostics.snapshot().at(-1)?.details).toEqual({ event: "topology", room: "AI", kind: "refresh" });
  });

  it("resets topology suppression on diagnostics clear and disable", () => {
    vi.useFakeTimers();
    const refresh = () => recordRoomEvent("AI", EVENT_NEIGHBORS, "", null);
    networkDiagnostics.setEnabled(true);
    refresh();
    refresh();
    networkDiagnostics.clear();
    refresh();
    expect(networkDiagnostics.snapshot().map(entry => entry.details)).toEqual([{ event: "topology", room: "AI", kind: "refresh" }]);
    refresh();
    networkDiagnostics.setEnabled(false);
    refresh();
    networkDiagnostics.setEnabled(true);
    refresh();
    expect(networkDiagnostics.snapshot().map(entry => entry.details)).toEqual([{ event: "topology", room: "AI", kind: "refresh" }]);
  });

  it("preserves the event names and levels for every public room event number", () => {
    networkDiagnostics.setEnabled(true);
    for (let type = 1; type <= 12; type++) recordRoomEvent("AI", type, "dummy-peer", { count: type });
    expect(networkDiagnostics.snapshot().map(entry => [entry.details.event, entry.level])).toEqual([
      ["topology", "info"], ["peer-connected", "info"], ["peer-disconnected", "info"], ["topology", "info"],
      ["aoi-entered", "info"], ["aoi-left", "info"], ["topology", "info"], ["topology", "info"],
      ["all-connections-lost", "warn"], ["joined", "info"], ["room-join-failed", "warn"], ["leave", "info"],
    ]);
  });
});
