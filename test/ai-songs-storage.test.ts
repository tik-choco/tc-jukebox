import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_PART_BYTES, defaultAppState } from "@tik-choco/mistvault";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import { createAiSongManager } from "../src/background/ai-songs";
import { friendShare } from "../src/background/friends";
import { aiSongBackupStatus } from "../src/offscreen/ai-song-backup";
import { aiTarget } from "../src/shared/ai-consent";
import { migrateAiSettings } from "../src/shared/ai-config";
import { createProvider, patchProvider } from "@tik-choco/mistai/llm-config";
import type { AiSongDashboardRequest, AiSongOffscreenRequest, AiSongReply } from "../src/shared/ai-song-messages";
import { aiSongTrack, publicMusicLibrary, readAiSongs } from "../src/shared/ai-songs";
import type { AiSong } from "../src/shared/ai-songs";
import { aiBatches, buildTaggingMessages } from "../src/shared/ai-tagging";
import { CONSENT_VERSION } from "../src/shared/consent";
import type { LocalData } from "../src/shared/storage";
import { vaultEntry, vaultLocal } from "./vault-fixtures";

const hash = "0".repeat(64);
const song: AiSong = { id: `ai:${hash}`, partId: `f:${hash}`, title: "試験曲", prompt: "試験プロンプト", model: "dummy-music",
  mime: "audio/wav", bytes: 12, createdAt: 1, updatedAt: 1, visibility: "private" };
const offscreen = { target: "offscreen" } as const;
const background = { target: "background" } as const;
const generation = 0;
afterEach(() => vi.unstubAllGlobals());

function fixture(ensureOffscreen = vi.fn(async () => {})) {
  const data = vaultLocal();
  data.settings.ai = migrateAiSettings({ mode: "http", baseUrl: "http://localhost:6478/v1", model: "dummy-music" });
  data.consent = { version: CONSENT_VERSION, decidedAt: 1, global: "off", allSites: false, autoImport: false };
  data.aiConsent = { at: 1, target: aiTarget(data.settings.ai) };
  const send = vi.fn(async (_request: AiSongOffscreenRequest): Promise<AiSongReply> => ({ ok: true, song }));
  const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, patch); });
  const play = vi.fn(async () => {});
  const remove = vi.fn(async () => {});
  vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async () => ({})) } } });
  const manager = createAiSongManager({ run: action => action(), getData: () => data, save, send, play, remove,
    ensureOffscreen, isCurrent: () => generation });
  return { data, send, play, remove, manager, act: (request: AiSongDashboardRequest) => manager.dashboard(request) };
}

describe("AI song metadata and privacy", () => {
  it("resolves the composition task independently of the default model", async () => {
    const { data, send, act } = fixture();
    const providerId = createProvider(data.settings.ai, "ダミーの作曲先");
    patchProvider(data.settings.ai, providerId, { baseUrl: "http://localhost:9000/v1" });
    data.settings.aiLocal = { tasks: { composition: { ref: { providerId, model: "dummy-music" }, reasoningEffort: "none" } }, roomProvide: {}, recentModels: [] };
    const target = JSON.stringify(["http", "http://localhost:9000/v1", "dummy-music"]);
    await expect(act({ ...background, type: "ai-song-compose", model: song.model, prompt: song.prompt })).rejects.toThrow("AI_CONSENT_REQUIRED");
    expect(send).not.toHaveBeenCalled();
    data.aiConsent = { at: 1, target };
    await act({ ...background, type: "ai-song-compose", model: song.model, prompt: song.prompt, consentTarget: target });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ consentTarget: target }));
  });

  it("checks the approved destination and revision after offscreen initialization", async () => {
    const ensure = vi.fn(async () => {});
    const { data, send, act } = fixture(ensure);
    const target = aiTarget(data.settings.ai);
    ensure.mockImplementation(async () => { data.settings.ai.updatedAt = "dummy-changed-revision"; });
    await expect(act({ ...background, type: "ai-song-compose", model: song.model, prompt: song.prompt,
      consentTarget: target, aiRevision: data.settings.ai.updatedAt })).rejects.toThrow("errAiCompositionCancelled");
    expect(send).not.toHaveBeenCalled();
    await expect(act({ ...background, type: "ai-song-models", consentTarget: "dummy-other" })).rejects.toThrow("errAiCompositionCancelled");
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps generated songs private by default and updates local references on rename and delete", async () => {
    const { data, send, play, remove, act } = fixture();
    const id = song.id;
    expect(await act({ ...background, type: "ai-song-compose", model: song.model, prompt: song.prompt })).toEqual({ ok: true, song });
    expect(send).toHaveBeenCalledWith({ ...offscreen, type: "ai-song-compose", model: song.model, prompt: song.prompt,
      requestId: expect.any(String), consentTarget: aiTarget(data.settings.ai), aiRevision: data.settings.ai.updatedAt });
    expect(readAiSongs(data.aiSongs).items[id]).toEqual(song);
    await act({ ...background, type: "ai-song-play", id });
    expect(play).toHaveBeenCalledWith(aiSongTrack(song));
    await act({ ...background, type: "ai-song-add-library", id });
    await act({ ...background, type: "ai-song-add-library", id });
    expect(data.library).toHaveLength(2);
    data.playlists.items.demo = { id: "demo", name: "一覧", tracks: [aiSongTrack(song)], createdAt: 1, updatedAt: 1 };
    await act({ ...background, type: "ai-song-rename", id, title: "改名" });
    expect(data.library[1].track.title).toBe("改名");
    expect(data.playlists.items.demo.tracks[0].title).toBe("改名");
    await act({ ...background, type: "ai-song-delete", id });
    expect(remove).toHaveBeenCalledWith(id);
    expect(data.aiSongs?.deleted[id]).toBeGreaterThan(1);
    expect(data.aiSongs?.items[id]).toBeUndefined();
    expect(data.library).toHaveLength(1);
    expect(data.playlists.items.demo.tracks).toEqual([]);
  });

  it("explicitly excludes local songs from public and friend libraries and AI tagging even with shared flags and provider IDs", () => {
    const ordinary = vaultEntry();
    const privateSong = { ...ordinary, shared: true, friendHidden: false, track: { ...aiSongTrack(song), youtubeId: ordinary.track.youtubeId } };
    expect(publicMusicLibrary([privateSong, ordinary])).toEqual([ordinary]);
    expect(friendShare([privateSong])).toEqual([]);
    expect(aiBatches([privateSong, ordinary])).toEqual([[ordinary]]);
    expect(() => buildTaggingMessages([privateSong])).toThrow();
  });

  it("requires fresh consent for composition and sharing; cancel discards a late successful response", async () => {
    const { data, send, act } = fixture();
    const compose = { ...background, type: "ai-song-compose", model: song.model, prompt: song.prompt } as const;
    data.consent!.version = 0;
    await expect(act(compose)).rejects.toThrow("AI_CONSENT_REQUIRED");
    expect(send).not.toHaveBeenCalled();
    data.aiSongs = { items: { [song.id]: song }, deleted: {} };
    await expect(act({ ...background, type: "ai-song-visibility", id: song.id, visibility: "friends" })).rejects.toThrow("AI_CONSENT_REQUIRED");
    data.consent!.version = CONSENT_VERSION;
    data.aiSongs = undefined;
    let reply!: (value: AiSongReply) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
    const active = act(compose);
    const cancelled = expect(active).rejects.toThrow("errAiCompositionCancelled");
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await expect(act(compose)).rejects.toThrow("errAiCompositionInProgress");
    await act({ ...background, type: "ai-song-cancel" });
    expect(send).toHaveBeenLastCalledWith({ ...offscreen, type: "ai-song-cancel", requestId: expect.any(String) });
    reply({ ok: true, song });
    await cancelled;
    expect(data.aiSongs).toBeUndefined();
  });

  it("blocks received songs from unknown senders, keeps received songs private and only revokes the matching sender", async () => {
    const { data, act, manager } = fixture();
    const { did } = await createDidIdentity();
    const received = { ...song, source: { did, name: "試験フレンド", id: song.id } };
    const incoming = { ...background, type: "ai-song-received", song: received } as const;
    await expect(manager.internal(incoming)).rejects.toThrow("errAiSongUnverifiedFriend");
    data.friendState.friends.push({ did, name: "試験フレンド", online: true, addedAt: 1 });
    await manager.internal(incoming);
    const id = song.id;
    expect(data.aiSongs?.items[id].visibility).toBe("private");
    await expect(act({ ...background, type: "ai-song-visibility", id, visibility: "friends" })).rejects.toThrow("errAiSongReshareForbidden");
    await manager.internal({ ...background, type: "ai-song-revoked", did: "unknown", id });
    expect(data.aiSongs?.items[id]).toBeDefined();
    await manager.internal({ ...background, type: "ai-song-revoked", did, id });
    await manager.internal(incoming);
    expect(data.aiSongs?.items[id]).toBeUndefined();
    await manager.internal({ ...incoming, reoffer: true });
    expect(data.aiSongs?.items[id]).toBeDefined();
  });

  it("distinguishes acknowledged parts, unsynced updates, and known vault limits", async () => {
    const songs = { items: { [song.id]: song }, deleted: {} };
    const state = { ...defaultAppState(), lastSeq: 1, parts: { [song.partId]: { hash, seq: 1 } } };
    const has = vi.fn(async () => true);
    expect(await aiSongBackupStatus(songs, state, has)).toEqual({ [song.id]: { updatedAt: 1, status: "synced" } });
    expect(await aiSongBackupStatus(songs, { ...state, dirty: true }, has)).toEqual({});
    const omitted = { ...state, parts: {}, omitted: [song.partId] };
    expect(await aiSongBackupStatus(songs, omitted, async () => false)).toEqual({});
    expect(await aiSongBackupStatus(songs, omitted, has)).toEqual({ [song.id]: { updatedAt: 1, status: "too-large" } });
    const large = { ...song, bytes: DEFAULT_MAX_PART_BYTES + 1 };
    expect(await aiSongBackupStatus({ ...songs, items: { [song.id]: large } }, undefined, has))
      .toEqual({ [song.id]: { updatedAt: 1, status: "too-large" } });
  });
});
