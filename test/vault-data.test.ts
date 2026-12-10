import { describe, expect, it } from "vitest";
import { createVaultSnapshot, MAX_VAULT_BYTES, parseVaultData } from "../src/shared/vault-data";
import { LIBRARY_TOMBSTONE_TTL, MAX_LIBRARY_TOMBSTONES } from "../src/shared/library-tombstones";
import { changesVaultData, preparePersistencePatch } from "../src/shared/persistence";
import { emptyPlaylists } from "../src/shared/playlists";
import { vaultEntry, vaultLocal } from "./vault-fixtures";

describe("portable vault snapshot", () => {
  it("excludes identity, friend secrets, service credentials, device state and enrichment caches", () => {
    const local = vaultLocal();
    Object.assign(local, {
      did: "dummy identity", nodeId: "dummy node", privateKey: "dummy private key",
      friendState: { friends: [{ pairKey: "dummy pair key" }], invites: [{ secret: "dummy invitation" }] },
      spotifyAuth: { accessToken: "dummy access", refreshToken: "dummy refresh", expiresAt: 10 },
      aiTagCache: { dummy: "dummy tags" }, metaCache: { dummy: "dummy metadata" },
      peers: { dummy: "dummy peer" }, vaultCode: "dummy code", overlayUiDefault: { x: 8, y: 9, minimized: true },
    });
    local.settings.displayName = "dummy display";
    local.settings.spotifyClientId = "dummy client";
    Object.assign(local.settings.ai, { apiKey: "dummy api key", endpoint: "https://dummy.invalid" });
    Object.assign(local.library[0], { aiNameLookup: { title: "dummy cache", retryAt: 10 }, metaCheckedAt: 10 });
    Object.assign(local.library[0].track, { privateKey: "dummy nested private key" });
    const snapshot = createVaultSnapshot(local);
    const encoded = JSON.stringify(snapshot);
    for (const excluded of ["dummy identity", "dummy node", "dummy private key", "dummy pair key", "dummy invitation", "dummy access",
      "dummy refresh", "dummy tags", "dummy metadata", "dummy peer", "dummy code", "dummy display", "dummy client", "dummy api key", "dummy cache", "dummy.invalid", "dummy nested private key"])
      expect(encoded).not.toContain(excluded);
    expect(Object.keys(snapshot.settings).sort()).toEqual(["overlayEnabled", "overlayHiddenSites", "showDeveloperInfo"]);
    expect(snapshot.library[0]).toEqual(vaultEntry());
    expect(local.library[0]).toHaveProperty("metaCheckedAt", 10);
  });

  it("normalizes legacy library and mix timestamps and preserves playable mix snapshots", () => {
    const local = vaultLocal();
    delete local.library[0].updatedAt;
    local.mixes = [{ id: "dummy-mix", name: "Dummy Mix", createdAt: 1, members: ["self"], trackKeys: ["dummy-track-key"], ai: false }];
    local.mixTracks = { "dummy-mix": { count: 20, tracks: { "dummy-track-key": vaultEntry().track } } };
    const snapshot = createVaultSnapshot(local);
    expect(snapshot.library[0].updatedAt).toBe(2);
    expect(snapshot.mixes.items["dummy-mix"].updatedAt).toBe(1);
    expect(snapshot.mixes.items["dummy-mix"].snapshot).toEqual(local.mixTracks["dummy-mix"]);
    expect(parseVaultData(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  });

  it("prunes expired legacy library tombstones before validating a snapshot at the count limit", () => {
    const local = vaultLocal();
    local.libraryDeleted = Object.fromEntries(Array.from({ length: MAX_LIBRARY_TOMBSTONES }, (_, index) => [`dummy-${index}`, 100]));
    local.libraryDeleted["dummy-expired"] = 99;
    const snapshot = createVaultSnapshot(local, LIBRARY_TOMBSTONE_TTL + 100);
    expect(Object.keys(snapshot.libraryDeleted)).toHaveLength(MAX_LIBRARY_TOMBSTONES);
    expect(snapshot.libraryDeleted).not.toHaveProperty("dummy-expired");
    expect(snapshot.libraryPrunedBefore).toBe(100);
    expect(local.libraryDeleted["dummy-expired"]).toBe(99);
    expect(() => parseVaultData({ ...snapshot, libraryDeleted: local.libraryDeleted })).toThrow();
  });

  it("advances the library boundary on capacity pruning even when all tombstones are recent", () => {
    const local = vaultLocal();
    const now = LIBRARY_TOMBSTONE_TTL + 100;
    local.libraryDeleted = Object.fromEntries(Array.from({ length: MAX_LIBRARY_TOMBSTONES }, (_, index) => [`dummy-${index}`, 110 + index]));
    const patch = preparePersistencePatch(local, { library: [] }, now);
    const snapshot = createVaultSnapshot({ ...local, ...patch }, now);
    expect(Object.keys(patch.libraryDeleted!)).toHaveLength(MAX_LIBRARY_TOMBSTONES);
    expect(snapshot.libraryDeleted).not.toHaveProperty("dummy-0");
    expect(snapshot.libraryDeleted[local.library[0].track.id]).toBe(now);
    expect(patch.libraryPrunedBefore).toBe(111);
    expect(snapshot.libraryPrunedBefore).toBe(111);
    const legacyOversized = createVaultSnapshot({ ...local, libraryDeleted: { ...local.libraryDeleted, "dummy-new": now } }, now);
    expect(Object.keys(legacyOversized.libraryDeleted)).toHaveLength(MAX_LIBRARY_TOMBSTONES);
    expect(legacyOversized.libraryDeleted).not.toHaveProperty("dummy-0");
    expect(legacyOversized.libraryDeleted["dummy-new"]).toBe(now);
    expect(legacyOversized.libraryPrunedBefore).toBe(111);
  });
});

describe("external vault validation", () => {
  it("rejects malformed, oversized, wrong typed and unsupported snapshots", () => {
    const valid = createVaultSnapshot(vaultLocal());
    const invalid = [null, [], "bad", {}, { ...valid, schema: "dummy-schema" }, { ...valid, secret: "dummy" },
      { ...valid, library: null }, { ...valid, library: Array(10001).fill(vaultEntry()) },
      { ...valid, library: [{ ...vaultEntry(), liked: "true" }] }, { ...valid, library: [{ ...vaultEntry(), plays: -1 }] },
      { ...valid, library: [{ ...vaultEntry(), updatedAt: Infinity }] }, { ...valid, library: [vaultEntry(), vaultEntry()] },
      { ...valid, library: [{ ...vaultEntry(), track: { ...vaultEntry().track, youtubeId: "dummy" } }] },
      { ...valid, library: [{ ...vaultEntry(), track: { ...vaultEntry().track, unexpected: "dummy" } }] },
      { ...valid, libraryDeleted: { dummy: "2" } }, { ...valid, libraryPrunedBefore: -1 }, { ...valid, libraryPrunedBefore: null },
      { ...valid, settings: { ...valid.settings, displayName: "dummy" } },
      { ...valid, settings: { ...valid.settings, overlayEnabled: 1 } },
      { ...valid, settings: { ...valid.settings, overlayHiddenSites: ["https://dummy.invalid/"] } },
      { ...valid, settingsUpdatedAt: 0.5 }, { ...valid, playlists: { ...valid.playlists, prunedBefore: -1 } },
      { ...valid, mixes: { ...valid.mixes, items: { dummy: { name: "dummy" } } } },
      { ...valid, libraryDeleted: JSON.parse('{"__proto__":2}') },
      { ...valid, oversized: "x".repeat(MAX_VAULT_BYTES) }];
    for (const value of invalid) expect(() => parseVaultData(value)).toThrow();
  });

  it("defaults the library boundary for older snapshots", () => {
    const { libraryPrunedBefore: _boundary, ...legacy } = createVaultSnapshot(vaultLocal());
    expect(parseVaultData(legacy).libraryPrunedBefore).toBe(0);
  });

  it("validates nested playlist and mix structures atomically", () => {
    const valid = createVaultSnapshot(vaultLocal());
    const playlist = { id: "dummy-playlist", name: "Dummy", tracks: [vaultEntry().track], createdAt: 1, updatedAt: 2 };
    for (const patch of [{ id: "wrong" }, { name: 4 }, { tracks: Array(501).fill(vaultEntry().track) }, { visibility: "public" }, { updatedAt: 0 }]) {
      expect(() => parseVaultData({ ...valid, playlists: { ...valid.playlists, items: { "dummy-playlist": { ...playlist, ...patch } } } })).toThrow();
    }
    const mix = { id: "dummy-mix", name: "Dummy", createdAt: 1, updatedAt: 2, ai: false, members: ["self"], trackKeys: ["dummy-key"],
      snapshot: { count: 20, tracks: {} } };
    expect(() => parseVaultData({ ...valid, mixes: { ...valid.mixes, items: { "dummy-mix": mix } } })).toThrow();
    expect(valid.playlists).toEqual(emptyPlaylists());
  });
});

describe("radio state", () => {
  it("never enters the vault backup or the settings snapshot", () => {
    const local = vaultLocal();
    local.radio = { seed: { kind: "artist", artist: "dummy radio artist" }, startedAt: 10, history: [["dummy-radio-key"]] };
    const snapshot = createVaultSnapshot(local);
    const encoded = JSON.stringify(snapshot);
    expect(snapshot).not.toHaveProperty("radio");
    expect(snapshot.settings).not.toHaveProperty("radio");
    expect(encoded).not.toContain("dummy radio artist");
    expect(encoded).not.toContain("dummy-radio-key");
    expect(changesVaultData({ radio: local.radio })).toBe(false);
    expect(changesVaultData({ radio: undefined })).toBe(false);
  });
});
