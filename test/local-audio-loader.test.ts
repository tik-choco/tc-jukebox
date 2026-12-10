// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalAudio } from "../src/offscreen/local-audio";
import { createVaultParts } from "../src/offscreen/vault-parts";
import type { AiSong } from "../src/shared/ai-songs";
import type { LocalAudioRequest } from "../src/shared/local-audio";

vi.mock("../src/offscreen/vault-parts", () => ({ createVaultParts: vi.fn() }));

describe("offscreen の曲情報と音声の読み込み", () => {
  const id = `ai:${"a".repeat(64)}`;
  const song: AiSong = { id, title: "曲", prompt: "", model: "", mime: "audio/mpeg", bytes: 3,
    partId: `f:${"a".repeat(64)}`, createdAt: 0, updatedAt: 0, visibility: "private" };
  const load: LocalAudioRequest = { target: "offscreen", type: "local-audio", generation: 1,
    cmd: "load", id, position: 0, playing: false, volume: 50, muted: false };
  let read: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let audio: HTMLAudioElement;
  beforeEach(() => {
    sendMessage = vi.fn().mockResolvedValue({ ok: true, song });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    read = vi.fn(async () => new Uint8Array([73, 68, 51]));
    vi.mocked(createVaultParts).mockReturnValue({ read } as unknown as ReturnType<typeof createVaultParts>);
    audio = document.createElement("audio");
    vi.spyOn(audio, "load").mockImplementation(() => {});
    vi.spyOn(audio, "pause").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:dummy-audio");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("storage API がなくても共通関数から取得して音声を読める", async () => {
    const player = createLocalAudio(vi.fn(), undefined, () => audio);
    await player.command(load);
    expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "ai-song-context", scope: "song", id });
    expect(read).toHaveBeenCalledWith(song.partId);
    expect(audio.src).toBe("blob:dummy-audio");
    player.stop();
  });
  it("曲がなければ読み込みを拒否する", async () => {
    sendMessage.mockResolvedValue({ ok: true });
    const player = createLocalAudio(vi.fn(), undefined, () => audio);
    await expect(player.command(load)).rejects.toThrow("errLocalAudioNotFound");
    expect(read).not.toHaveBeenCalled();
  });
  it("形式とバイト数の不一致を拒否する", async () => {
    const player = createLocalAudio(vi.fn(), undefined, () => audio);
    sendMessage.mockResolvedValue({ ok: true, song: { ...song, mime: "audio/wav" } });
    await expect(player.command(load)).rejects.toThrow("errLocalAudioLoadFailed");
    sendMessage.mockResolvedValue({ ok: true, song: { ...song, bytes: 4 } });
    await expect(player.command(load)).rejects.toThrow("errLocalAudioLoadFailed");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
