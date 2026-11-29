import { expect, it } from "vitest";
import { PeerVersions } from "../src/background/peer-versions";
import { incompatibleHelloVersion } from "../src/core/protocol";
import { PROTOCOL_VERSION } from "../src/core/constants";

it("counts rejected hello senders once, updates versions and expires refreshed peers after ten minutes", () => {
  let now = 0;
  const peers = new PeerVersions(() => now);
  const version = PROTOCOL_VERSION + 1;
  peers.record("private-peer-a", version);
  peers.record("private-peer-b", version);
  now = 100;
  peers.record("private-peer-a", version + 1);
  expect(peers.counts()).toEqual([{ version, count: 1 }, { version: version + 1, count: 1 }]);
  expect(JSON.stringify(peers.counts())).not.toContain("private-peer");
  now = 600_000;
  expect(peers.counts()).toEqual([{ version: version + 1, count: 1 }]);
  now = 600_100;
  expect(peers.counts()).toEqual([]);
});

it("removes compatible or departed peers and clears the session without persistence", () => {
  const peers = new PeerVersions(() => 0);
  peers.record("one", PROTOCOL_VERSION + 1);
  peers.record("two", PROTOCOL_VERSION + 1);
  peers.record("invalid", NaN);
  peers.record("compatible", PROTOCOL_VERSION);
  peers.remove("one");
  expect(peers.counts()).toEqual([{ version: PROTOCOL_VERSION + 1, count: 1 }]);
  peers.clear();
  expect(peers.counts()).toEqual([]);
});

it("identifies only bounded incompatible GLOBAL hello envelopes including future profile formats", () => {
  const version = PROTOCOL_VERSION + 1;
  expect(incompatibleHelloVersion(JSON.stringify({ t: "hello", v: version, profile: { future: true } }))).toBe(version);
  expect(incompatibleHelloVersion(new TextEncoder().encode(JSON.stringify({ t: "hello", v: version })))).toBe(version);
  for (const payload of ["{", null, { t: "hello", v: PROTOCOL_VERSION }, { t: "list", v: version },
    { t: "hello", v: "3" }, { t: "hello", v: -1 }, JSON.stringify({ t: "hello", v: version, body: "x".repeat(65_536) })]) {
    expect(incompatibleHelloVersion(payload)).toBeUndefined();
  }
});
