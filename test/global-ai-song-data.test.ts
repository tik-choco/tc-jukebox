import { describe, expect, it } from "vitest";
import { MAX_GLOBAL_AI_SONG_BYTES, parseAiSong, readAiSongs } from "../src/shared/ai-songs";
import type { AiSong } from "../src/shared/ai-songs";
import { createVaultSnapshot, mergeVaultData, parseVaultData, protectVaultChanges } from "../src/shared/vault-data";
import { vaultLocal } from "./vault-fixtures";

const hash = "0".repeat(64);
const song: AiSong = {
  id: `ai:${hash}`, partId: `f:${hash}`, title: "試験曲", prompt: "ダミープロンプト", model: "dummy-model",
  mime: "audio/wav", bytes: 12, createdAt: 1, updatedAt: 1, visibility: "private",
};
const store = (value: AiSong) => ({ items: { [value.id]: value }, deleted: {} });

describe("per-song GLOBAL consent metadata", () => {
  it("defaults existing songs to off and preserves an explicit opt-in independently of friend visibility", () => {
    expect(MAX_GLOBAL_AI_SONG_BYTES).toBe(12 * 1024 * 1024);
    expect(parseAiSong(song, song.id)).not.toHaveProperty("globalShare");
    for (const visibility of ["private", "friends"] as const) {
      const value = { ...song, visibility, globalShare: true as const };
      expect(parseAiSong(value, value.id)).toEqual(value);
    }
  });

  it("removes GLOBAL consent from received songs while preserving the existing private normalization", () => {
    const value = { ...song, globalShare: true, visibility: "friends",
      source: { did: `did:key:z${"1".repeat(32)}`, name: "ダミー", id: song.id } };
    const parsed = parseAiSong(value, song.id);
    expect(parsed?.source).toEqual(value.source);
    expect(parsed?.visibility).toBe("private");
    expect(parsed).not.toHaveProperty("globalShare");
  });

  it("rejects malformed GLOBAL flags in local parsing and strict vault validation", () => {
    const snapshot = createVaultSnapshot(vaultLocal());
    for (const globalShare of [false, "true", 1, null, [], {}]) {
      const value = { ...song, globalShare };
      expect(parseAiSong(value, song.id)).toBeUndefined();
      expect(readAiSongs(store(value as unknown as AiSong)).items).toEqual({});
      expect(() => parseVaultData({ ...snapshot, aiSongs: store(value as unknown as AiSong) })).toThrow();
    }
  });

  it("round-trips explicit consent through snapshots, parsing and synchronization", () => {
    const local = vaultLocal();
    local.aiSongs = store({ ...song, globalShare: true });
    const snapshot = createVaultSnapshot(local);
    const remote = parseVaultData(JSON.parse(JSON.stringify(snapshot)));
    expect(remote.aiSongs?.items[song.id].globalShare).toBe(true);
    const empty = createVaultSnapshot(vaultLocal());
    expect(mergeVaultData(empty, remote).aiSongs?.items[song.id].globalShare).toBe(true);
    const legacy = { ...empty, aiSongs: store(song) };
    expect(mergeVaultData(empty, legacy).aiSongs?.items[song.id]).not.toHaveProperty("globalShare");
    const revoked = { ...snapshot, aiSongs: store({ ...song, updatedAt: 2 }) };
    expect(mergeVaultData(snapshot, revoked).aiSongs?.items[song.id]).not.toHaveProperty("globalShare");
    expect(protectVaultChanges(snapshot, revoked, snapshot).aiSongs?.items[song.id]).not.toHaveProperty("globalShare");
  });
});
