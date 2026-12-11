import { afterEach, describe, expect, it, vi } from "vitest";
import ja from "../public/_locales/ja/messages.json";
import en from "../public/_locales/en/messages.json";
import zh_CN from "../public/_locales/zh_CN/messages.json";
import { createRadioVaultBridge } from "../src/background/radio-vault";
import { PLAYLIST_TOMBSTONE_TTL } from "../src/shared/playlists";
import { emptyRadioStations, mergeRadioStations, pruneRadioStations, RADIO_STATION_LIMIT, RADIO_STATION_STORE_LIMIT, radioSeedKey, radioStationList,
  radioStationName, startableRadioSeed, truncatedRadioStationName } from "../src/shared/radio-stations";
import type { RadioStation, RadioStationStore } from "../src/shared/radio-stations";
import { parseRadioStation, parseRadioStations, parseRadioStationSeed } from "../src/shared/radio-station-validation";
import { parseRadioVault, protectRadioChanges, RADIO_VAULT_APP, RADIO_VAULT_SCHEMA } from "../src/shared/radio-vault";
import type { LocalData } from "../src/shared/storage";
import { song } from "./playlist-fixtures";
import homeSource from "../src/dashboard/home.tsx?raw";
import appSource from "../src/dashboard/app.tsx?raw";
import statusSource from "../src/shared/radio-status.tsx?raw";
import managerSource from "../src/background/radio-stations.ts?raw";
import stationsSource from "../src/shared/radio-stations.ts?raw";
import validationSource from "../src/shared/radio-station-validation.ts?raw";
import vaultSource from "../src/shared/radio-vault.ts?raw";
import runtimeSource from "../src/offscreen/radio-vault.ts?raw";
import storageSource from "../src/shared/storage.ts?raw";
import { vaultLocal } from "./vault-fixtures";

afterEach(() => vi.unstubAllGlobals());

const station = (id: string, updatedAt = 1, seed: RadioStation["seed"] = { kind: "taste" }, name = "ダミー局"): RadioStation =>
  ({ id, name, seed, createdAt: 1, updatedAt });
const store = (...items: RadioStation[]): RadioStationStore => ({ ...emptyRadioStations(), items: Object.fromEntries(items.map(item => [item.id, item])) });

describe("radio station validation", () => {
  it("accepts each starting point this version knows", () => {
    expect(parseRadioStationSeed({ kind: "taste" })).toEqual({ kind: "taste" });
    expect(parseRadioStationSeed({ kind: "artist", artist: " ダミー歌手 " })).toEqual({ kind: "artist", artist: "ダミー歌手" });
    expect(parseRadioStationSeed({ kind: "preset", id: "chill" })).toEqual({ kind: "preset", id: "chill" });
    expect(parseRadioStationSeed({ kind: "track", track: song() })).toEqual({ kind: "track", track: song() });
  });

  it("keeps only catalog details of a track, never plays, dates or likes", () => {
    const seed = parseRadioStationSeed({ kind: "track", track: { ...song(), plays: 9, liked: true, addedAt: 5 } });
    expect(seed).toEqual({ kind: "track", track: song() });
  });

  it("rejects malformed known starting points", () => {
    for (const seed of [{ kind: "artist", artist: "" }, { kind: "artist", artist: "x".repeat(121) }, { kind: "taste", "bad key": 1 }, JSON.parse('{"kind":"taste","constructor":1}'),
      { kind: "track", track: { ...song(), id: "dummy-wrong" } }, { kind: "preset", id: "__proto__" }, { kind: 1 }, null, []]) {
      expect(() => parseRadioStationSeed(seed), JSON.stringify(seed)).toThrow();
    }
  });

  it("keeps up to 8 newer properties on a known starting point and starts from the known part only", () => {
    const seed = { kind: "artist", artist: "ダミー歌手", mood: "calm", weights: { energy: 0.5 } };
    expect(parseRadioStationSeed(seed)).toEqual(seed);
    expect(startableRadioSeed(parseRadioStationSeed(seed))).toEqual({ kind: "artist", artist: "ダミー歌手" });
    expect(radioSeedKey(parseRadioStationSeed(seed))).toBe(radioSeedKey({ kind: "artist", artist: "ダミー歌手" }));
    const track = parseRadioStationSeed({ kind: "track", track: song(), extraNote: "x" });
    expect(startableRadioSeed(track)).toEqual({ kind: "track", track: song() });
    const preset = parseRadioStationSeed({ kind: "preset", id: "dummyNewPreset", level: 2 });
    expect(preset).toEqual({ kind: "preset", id: "dummyNewPreset", level: 2 });
    expect(startableRadioSeed(preset)).toBeUndefined();
    // The store keeps such a station instead of failing as a whole.
    const parsed = parseRadioStations(store(station("dummy-extra", 1, seed as never), station("dummy-taste")));
    expect(parsed.items["dummy-extra"].seed).toEqual(seed);
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`extra${index}`, index]));
    expect(() => parseRadioStationSeed({ kind: "taste", ...nine })).toThrow();
    expect(() => parseRadioStationSeed({ kind: "taste", note: "x".repeat(2001) })).toThrow();
  });

  it("keeps starting points from a newer version without letting them start", () => {
    const future = { kind: "dummyFuture", playlist: { id: "dummy-list", count: 3 }, flags: [true, null] };
    const preset = { kind: "preset", id: "dummyNewPreset" };
    expect(parseRadioStationSeed(future)).toEqual(future);
    expect(parseRadioStationSeed(preset)).toEqual(preset);
    expect(startableRadioSeed(parseRadioStationSeed(future))).toBeUndefined();
    expect(startableRadioSeed(parseRadioStationSeed(preset))).toBeUndefined();
    expect(startableRadioSeed({ kind: "preset", id: "chill" })).toEqual({ kind: "preset", id: "chill" });
    const parsed = parseRadioStations(store(station("dummy-future", 1, future as never), station("dummy-taste")));
    expect(Object.keys(parsed.items)).toEqual(["dummy-future", "dummy-taste"]);
    for (const seed of [JSON.parse('{"kind":"dummyFuture","__proto__":1}'),{ kind: "dummyFuture", deep: { a: { b: { c: { d: 1 } } } } },
      { kind: "dummyFuture", text: "x".repeat(9000) }, { kind: "9bad" }]) {
      expect(() => parseRadioStationSeed(JSON.parse(JSON.stringify(seed))), JSON.stringify(seed).slice(0, 40)).toThrow();
    }
  });

  it("cleans names and bounds them to 1-80 characters", () => {
    expect(radioStationName("  朝の\u0007ラジオ\n ")).toBe("朝のラジオ");
    expect(radioStationName("x".repeat(80))).toHaveLength(80);
    for (const name of ["", " \u0000 ", "x".repeat(81), 3]) expect(() => radioStationName(name)).toThrow();
    expect(parseRadioStation(station("dummy-a", 1, { kind: "taste" }, " 名前 "), "dummy-a").name).toBe("名前");
  });

  it("cuts a long default name to 80 characters without splitting a character", () => {
    const family = "👨‍👩‍👧";
    expect(truncatedRadioStationName("あ".repeat(79) + family + "のラジオ")).toBe("あ".repeat(79));
    expect(truncatedRadioStationName("あ".repeat(70) + family + "のラジオ")).toBe("あ".repeat(70) + family + "のラ");
    expect(truncatedRadioStationName(`${"曲".repeat(200)} のラジオ`)).toBe("曲".repeat(80));
    expect(truncatedRadioStationName(" 短い名前 ")).toBe("短い名前");
    expect(() => truncatedRadioStationName("  ")).toThrow();
  });

  it("rejects unknown fields, mismatched IDs, bad times and more than 200 stations", () => {
    expect(() => parseRadioStation({ ...station("dummy-a"), history: [] })).toThrow();
    expect(() => parseRadioStation(station("dummy-a"), "dummy-b")).toThrow();
    expect(() => parseRadioStation({ ...station("dummy-a"), updatedAt: 0, createdAt: 1 })).toThrow();
    expect(() => parseRadioStations({ ...store(), queue: [] })).toThrow();
    // Creation stops at 50, but a store merged from two devices may hold more and still reads.
    expect(RADIO_STATION_LIMIT).toBe(50);
    const full = store(...Array.from({ length: RADIO_STATION_STORE_LIMIT }, (_, index) => station(`dummy-${index}`)));
    expect(Object.keys(parseRadioStations(full).items)).toHaveLength(200);
    expect(() => parseRadioStations({ ...full, items: { ...full.items, "dummy-extra": station("dummy-extra") } })).toThrow("件数");
    expect(() => parseRadioVault({ ...store(), deleted: { big: 1, pad: "x".repeat(2 * 1024 * 1024) } })).toThrow("大きすぎ");
  });

  it("identifies the same starting point regardless of spelling and lists newest first", () => {
    expect(radioSeedKey({ kind: "artist", artist: "Dummy Artist" })).toBe(radioSeedKey({ kind: "artist", artist: " dummy artist" }));
    expect(radioSeedKey({ kind: "track", track: song(1) })).not.toBe(radioSeedKey({ kind: "track", track: song(2) }));
    expect(radioStationList(store({ ...station("dummy-old"), createdAt: 1 }, { ...station("dummy-new", 5), createdAt: 5 }))
      .map(item => item.id)).toEqual(["dummy-new", "dummy-old"]);
  });
});

describe("radio station merge", () => {
  it("keeps the later edit from either side", () => {
    const local = store(station("dummy-a", 5, { kind: "taste" }, "ローカル"), station("dummy-b", 1));
    const remote = store(station("dummy-a", 3, { kind: "taste" }, "リモート"), station("dummy-b", 4, { kind: "taste" }, "リモートB"));
    const merged = mergeRadioStations(local, remote);
    expect(merged.items["dummy-a"].name).toBe("ローカル");
    expect(merged.items["dummy-b"].name).toBe("リモートB");
    expect(mergeRadioStations(remote, local)).toEqual(merged);
  });

  it("does not bring back a deleted station unless it was edited later", () => {
    const deleted = { ...store(), deleted: { "dummy-a": 10 } };
    expect(mergeRadioStations(deleted, store(station("dummy-a", 9))).items).toEqual({});
    expect(mergeRadioStations(deleted, store(station("dummy-a", 10))).deleted).toEqual({ "dummy-a": 10 });
    expect(mergeRadioStations(deleted, store(station("dummy-a", 11))).items["dummy-a"]).toBeDefined();
  });

  it("drops remote-only stations older than the local prune boundary and expires tombstones after 90 days", () => {
    const now = 1_000 * PLAYLIST_TOMBSTONE_TTL;
    const local = pruneRadioStations({ ...store(), deleted: { "dummy-a": 5 } }, now);
    expect(local.deleted).toEqual({});
    expect(local.prunedBefore).toBe(now - PLAYLIST_TOMBSTONE_TTL + 1);
    expect(mergeRadioStations(local, store(station("dummy-a", 4))).items).toEqual({});
    expect(mergeRadioStations(local, store(station("dummy-new", now))).items["dummy-new"]).toBeDefined();
  });
});

describe("radio station vault bridge", () => {
  async function fixture(initial = store()) {
    const data = vaultLocal();
    data.radioStationsV1 = initial;
    const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, structuredClone(patch)); });
    const bridge = createRadioVaultBridge({ getData: () => data, save });
    const snapshot = await bridge.handle({ type: "radio-vault-snapshot" });
    if (!("revision" in snapshot)) throw new Error("missing revision");
    return { data, save, bridge, snapshot };
  }

  it("uses its own versioned app", () => {
    expect([RADIO_VAULT_APP, RADIO_VAULT_SCHEMA]).toEqual(["tc-jukebox-radio-v1", "tc-jukebox-radio/v1"]);
  });

  it("snapshots the stored stations and applies a restored state", async () => {
    const app = await fixture(store(station("dummy-a")));
    expect(app.snapshot.state).toEqual(store(station("dummy-a")));
    await app.bridge.handle({ type: "radio-vault-apply", revision: app.snapshot.revision, state: store(station("dummy-a"), station("dummy-b", 2)) });
    expect(Object.keys(app.data.radioStationsV1!.items).sort()).toEqual(["dummy-a", "dummy-b"]);
    // A snapshot applies once.
    await expect(app.bridge.handle({ type: "radio-vault-apply", revision: app.snapshot.revision, state: store() })).rejects.toThrow();
  });

  it("protects a local rename and deletion made after the snapshot", async () => {
    const now = Date.now();
    const app = await fixture(store(station("dummy-a", now), station("dummy-b", now)));
    app.data.radioStationsV1 = { ...store(station("dummy-a", now + 1, { kind: "taste" }, "ローカル")), deleted: { "dummy-b": now + 1 } };
    await app.bridge.handle({ type: "radio-vault-apply", revision: app.snapshot.revision,
      state: store(station("dummy-a", now + 100, { kind: "taste" }, "リモート"), station("dummy-b", now + 100)) });
    expect(app.data.radioStationsV1!.items["dummy-a"].name).toBe("ローカル");
    expect(app.data.radioStationsV1!.items["dummy-b"]).toBeUndefined();
    expect(app.data.radioStationsV1!.deleted["dummy-b"]).toBe(now + 1);
  });

  it("rejects an invalid or oversized remote state without saving", async () => {
    const app = await fixture(store(station("dummy-a")));
    const before = structuredClone(app.data.radioStationsV1);
    await expect(app.bridge.handle({ type: "radio-vault-apply", revision: app.snapshot.revision,
      state: store({ ...station("dummy-b"), name: "" }) })).rejects.toThrow();
    const many = store(...Array.from({ length: RADIO_STATION_STORE_LIMIT }, (_, index) => station(`dummy-remote-${index}`)));
    await expect(app.bridge.handle({ type: "radio-vault-apply", revision: app.snapshot.revision, state: many })).rejects.toThrow("件数");
    expect(app.save).not.toHaveBeenCalled();
    expect(app.data.radioStationsV1).toEqual(before);
  });

  it("applies 50 local and 50 remote stations together", async () => {
    const local = store(...Array.from({ length: RADIO_STATION_LIMIT }, (_, index) => station(`dummy-local-${index}`)));
    const app = await fixture(local);
    const remote = store(...Array.from({ length: RADIO_STATION_LIMIT }, (_, index) => station(`dummy-remote-${index}`)));
    await app.bridge.handle({ type: "radio-vault-apply", revision: app.snapshot.revision, state: remote });
    expect(Object.keys(app.data.radioStationsV1!.items)).toHaveLength(100);
  });

  it("keeps protectRadioChanges a pure merge when nothing changed locally", () => {
    const base = store(station("dummy-a"));
    expect(protectRadioChanges(base, base, store(station("dummy-a", 4)))).toEqual(store(station("dummy-a", 4)));
  });
});

it("provides the radio station text in every locale", () => {
  const sources = [homeSource, appSource, statusSource, managerSource, stationsSource, validationSource, vaultSource, runtimeSource, storageSource].join("\n");
  const keys = new Set(Array.from(sources.matchAll(/"((?:radioStation|vaultErrorRadio)\w*)"/g), ([, key]) => key)
    .filter(key => key !== "radioStationsV1"));
  expect(keys.size).toBeGreaterThan(15);
  for (const catalog of [ja, en, zh_CN] as Record<string, { message: string }>[]) {
    for (const key of keys) {
      expect(catalog[key]?.message.trim(), key).toBeTruthy();
      expect(catalog[key].message.match(/\$\d/g), key).toEqual((ja as Record<string, { message: string }>)[key].message.match(/\$\d/g));
    }
  }
});
