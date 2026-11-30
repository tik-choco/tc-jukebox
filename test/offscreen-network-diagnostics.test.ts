import { afterEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../src/core/constants";
import { networkDiagnostics } from "../src/shared/network-diagnostics";
import { recordRoomEvent, recordWire } from "../src/offscreen/network-diagnostics";

afterEach(() => {
  networkDiagnostics.setEnabled(false);
  networkDiagnostics.clear();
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
    networkDiagnostics.setEnabled(true);
    recordRoomEvent("pair", 4, "dummy-peer");
    expect(networkDiagnostics.snapshot()[0].details).toMatchObject({ event: "topology", room: "pair" });
  });

  it("records topology only when room, peer or content changes across duplicate subscribers", () => {
    networkDiagnostics.setEnabled(true);
    const payload = { neighbors: ["dummy-neighbor-a"] };
    recordRoomEvent("AI", 4, "dummy-peer", payload, "dummy-room-a");
    recordRoomEvent("AI", 4, "dummy-peer", { ...payload }, "dummy-room-a");
    recordRoomEvent("AI", 1, "dummy-peer", { ...payload }, "dummy-room-a");
    recordRoomEvent("AI", 4, "dummy-peer", { neighbors: ["dummy-neighbor-b"] }, "dummy-room-a");
    recordRoomEvent("AI", 4, "dummy-peer", payload, "dummy-room-b");
    recordRoomEvent("AI", 4, "dummy-other-peer", payload, "dummy-room-a");
    expect(networkDiagnostics.snapshot()).toHaveLength(4);
    expect(JSON.stringify(networkDiagnostics.snapshot())).not.toMatch(/dummy-/);
  });

  it("suppresses repeated normalized hints and resets topology history after clearing or lifecycle changes", () => {
    networkDiagnostics.setEnabled(true);
    for (let index = 0; index < 10; index++) recordRoomEvent("GLOBAL", 4, "", null);
    expect(networkDiagnostics.snapshot()).toHaveLength(1);
    networkDiagnostics.clear();
    recordRoomEvent("GLOBAL", 4, "", null);
    recordRoomEvent("GLOBAL", 9, "", null);
    recordRoomEvent("GLOBAL", 4, "", null);
    expect(networkDiagnostics.snapshot().map(entry => entry.details.event)).toEqual(["topology", "all-connections-lost", "topology"]);
    networkDiagnostics.setEnabled(false);
    networkDiagnostics.setEnabled(true);
    recordRoomEvent("GLOBAL", 4, "", null);
    expect(networkDiagnostics.snapshot()).toHaveLength(1);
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
