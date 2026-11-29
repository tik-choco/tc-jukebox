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

  it("records topology events without external payloads", () => {
    networkDiagnostics.setEnabled(true);
    recordRoomEvent("pair", 4, "dummy-peer");
    expect(networkDiagnostics.snapshot()[0].details).toMatchObject({ event: "topology", room: "pair" });
  });
});
