import { afterEach, describe, expect, it } from "vitest";
import { networkDiagnostics } from "../src/shared/network-diagnostics";
import { observePeerPaths, peerPathFromStats } from "../src/offscreen/peer-path";
import type { PeerPath } from "../src/offscreen/peer-path";

const ADDRESSES = ["192.0.2.10", "198.51.100.7", "203.0.113.5", "2001:db8::1", "dummy-host.local"];

function chromeStats(local: string, remote: string): Map<string, Record<string, unknown>> {
  const entries: Record<string, unknown>[] = [
    { id: "T01", type: "transport", selectedCandidatePairId: "CP-selected", dtlsState: "connected" },
    { id: "CP-other", type: "candidate-pair", localCandidateId: "L-host", remoteCandidateId: "R-host", state: "failed", nominated: false },
    { id: "CP-selected", type: "candidate-pair", localCandidateId: "L-sel", remoteCandidateId: "R-sel", state: "succeeded",
      nominated: true, currentRoundTripTime: 0.042 },
    { id: "L-host", type: "local-candidate", candidateType: "host", address: "192.0.2.10", ip: "192.0.2.10", port: 50000,
      protocol: "udp", foundation: "1" },
    { id: "R-host", type: "remote-candidate", candidateType: "host", address: "dummy-host.local", port: 50001, protocol: "udp" },
    { id: "L-sel", type: "local-candidate", candidateType: local, address: "203.0.113.5", ip: "203.0.113.5", port: 3478,
      relatedAddress: "192.0.2.10", relatedPort: 50000, url: "turn:dummy-host.local", protocol: "udp" },
    { id: "R-sel", type: "remote-candidate", candidateType: remote, address: "2001:db8::1", ip: "198.51.100.7", port: 62000,
      protocol: "udp" },
  ];
  return new Map(entries.map(entry => [entry.id as string, entry] as const));
}

afterEach(() => {
  networkDiagnostics.setEnabled(false);
  networkDiagnostics.clear();
});

describe("peerPathFromStats", () => {
  it.each([
    ["host", "host", "direct"],
    ["srflx", "prflx", "direct"],
    ["relay", "srflx", "relayed"],
    ["host", "relay", "relayed"],
  ])("maps the selected pair %s/%s to %s", (local, remote, connection) => {
    expect(peerPathFromStats(chromeStats(local, remote), 1234.4)).toEqual({
      event: "peer-path", connection, localCandidateType: local, remoteCandidateType: remote, durationMs: 1234,
    });
  });

  it("never copies addresses, ports or candidate IDs", () => {
    const path = peerPathFromStats(chromeStats("relay", "srflx"), 10)!;
    expect(Object.keys(path).sort()).toEqual(["connection", "durationMs", "event", "localCandidateType", "remoteCandidateType"]);
    const serialized = JSON.stringify(path);
    for (const field of ["address", "ip", "port", "relatedAddress", "url", "foundation", "CandidateId"]) expect(serialized).not.toContain(field);
    for (const value of [...ADDRESSES, "L-sel", "R-sel", "CP-selected", "3478", "62000"]) expect(serialized).not.toContain(value);
  });

  it("falls back to a selected or nominated succeeded pair without transport stats", () => {
    const firefox = [...chromeStats("srflx", "srflx").values()].filter(value => value.type !== "transport")
      .map(value => value.id === "CP-selected" ? { ...value, selected: true } : value);
    expect(peerPathFromStats(firefox)).toEqual({ event: "peer-path", connection: "direct", localCandidateType: "srflx",
      remoteCandidateType: "srflx" });
    const nominated = [...chromeStats("relay", "host").values()].filter(value => value.type !== "transport");
    expect(peerPathFromStats(nominated)?.connection).toBe("relayed");
  });

  it("returns nothing when no pair is selected or a candidate type is unknown", () => {
    expect(peerPathFromStats([])).toBeUndefined();
    expect(peerPathFromStats([{ id: "CP", type: "candidate-pair", state: "in-progress" }])).toBeUndefined();
    expect(peerPathFromStats(chromeStats("192.0.2.10", "host"))).toBeUndefined();
  });

  it("keeps only the allowlisted fields when recorded in the network log", () => {
    networkDiagnostics.setEnabled(true);
    const path = peerPathFromStats(chromeStats("relay", "host"), 812)!;
    networkDiagnostics.record("p2p", "info", () => ({ ...path, address: "192.0.2.10", ip: "203.0.113.5" }));
    const [entry] = networkDiagnostics.snapshot();
    expect(entry.details).toEqual({ event: "peer-path", connection: "relayed", localCandidateType: "relay",
      remoteCandidateType: "host", durationMs: 812 });
    for (const value of ADDRESSES) expect(JSON.stringify(entry)).not.toContain(value);
  });
});

describe("observePeerPaths", () => {
  class FakePeerConnection extends EventTarget {
    connectionState = "new";
    constructor(readonly config?: unknown) { super(); }
    getStats() { return Promise.resolve(chromeStats("srflx", "relay")); }
    connect() {
      this.connectionState = "connected";
      this.dispatchEvent(new Event("connectionstatechange"));
    }
  }

  it("logs one peer-path entry per connection once it connects", async () => {
    const target = { RTCPeerConnection: FakePeerConnection as unknown as typeof RTCPeerConnection };
    const recorded: PeerPath[] = [];
    let clock = 100;
    observePeerPaths(target, path => recorded.push(path), () => true, () => clock);
    const Wrapped = target.RTCPeerConnection as unknown as typeof FakePeerConnection;
    expect(Wrapped).not.toBe(FakePeerConnection);
    const connection = new Wrapped({ iceServers: [] });
    expect(connection).toBeInstanceOf(FakePeerConnection);
    expect(connection.config).toEqual({ iceServers: [] });
    clock = 350;
    connection.connect();
    connection.connect();
    await Promise.resolve();
    await Promise.resolve();
    expect(recorded).toEqual([{ event: "peer-path", connection: "relayed", localCandidateType: "srflx",
      remoteCandidateType: "relay", durationMs: 250 }]);
  });

  it("skips stats while the network log is off and does nothing without WebRTC", async () => {
    const target = { RTCPeerConnection: FakePeerConnection as unknown as typeof RTCPeerConnection };
    const recorded: PeerPath[] = [];
    observePeerPaths(target, path => recorded.push(path), () => false);
    const connection = new (target.RTCPeerConnection as unknown as typeof FakePeerConnection)();
    let statsRead = false;
    connection.getStats = () => { statsRead = true; return Promise.resolve(chromeStats("host", "host")); };
    connection.connect();
    await Promise.resolve();
    expect(statsRead).toBe(false);
    expect(recorded).toEqual([]);
    const empty: { RTCPeerConnection?: typeof RTCPeerConnection } = {};
    expect(() => observePeerPaths(empty)).not.toThrow();
    expect(empty.RTCPeerConnection).toBeUndefined();
  });
});
