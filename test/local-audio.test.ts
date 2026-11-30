// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalAudio } from "../src/offscreen/local-audio";
import type { LocalAudioEvent, LocalAudioRequest } from "../src/shared/local-audio";

afterEach(() => vi.restoreAllMocks());

function fixture() {
  const events: LocalAudioEvent[] = [];
  const audio = document.createElement("audio");
  vi.spyOn(audio, "load").mockImplementation(() => {});
  vi.spyOn(audio, "play").mockResolvedValue();
  vi.spyOn(audio, "pause").mockImplementation(() => {});
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:dummy-audio");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  Object.defineProperty(audio, "duration", { configurable: true, value: 60 });
  const read = vi.fn(async () => new Blob([new Uint8Array([73, 68, 51])]));
  const player = createLocalAudio(event => events.push(event), read, () => audio);
  const load: LocalAudioRequest = { target: "offscreen", type: "local-audio", generation: 1, cmd: "load",
    id: `ai:${"a".repeat(64)}`, position: 5, playing: true, volume: 40, muted: false };
  const command = (cmd: "play" | "pause" | "seek" | "volume" | "mute" | "stop", value?: number) =>
    player.command({ target: "offscreen", type: "local-audio", generation: 1, cmd, value });
  return { player, audio, read, load, command, events };
}

describe("offscreen の audio 要素", () => {
  it("保存音声を読み、メタデータの後で指定位置から再生する", async () => {
    const { player, audio, read, load } = fixture();
    await player.command(load);
    expect(read).toHaveBeenCalledWith(load.id);
    expect(audio.volume).toBe(0.4);
    expect(audio.play).not.toHaveBeenCalled();
    audio.dispatchEvent(new Event("loadedmetadata"));
    expect(audio.currentTime).toBe(5);
    expect(audio.play).toHaveBeenCalledOnce();
  });
  it("一時停止・シーク・音量・ミュートと完走通知に対応する", async () => {
    const { player, audio, load, command, events } = fixture();
    await player.command(load);
    audio.dispatchEvent(new Event("loadedmetadata"));
    await command("pause");
    expect(audio.pause).toHaveBeenCalledOnce();
    await command("seek", 100);
    expect(audio.currentTime).toBe(60);
    await command("volume", 35);
    await command("mute", 1);
    expect(audio.volume).toBe(0.35);
    expect(audio.muted).toBe(true);
    Object.defineProperty(audio, "ended", { value: true });
    audio.dispatchEvent(new Event("ended"));
    expect(events.at(-1)).toMatchObject({ event: "state", ended: true, playing: false, duration: 60 });
    player.stop();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:dummy-audio");
    expect(audio.hasAttribute("src")).toBe(false);
  });
  it("メタデータ待ち中の一時停止とシークを尊重する", async () => {
    const { player, audio, load, command } = fixture();
    await player.command(load);
    await command("pause");
    await command("seek", 25);
    audio.dispatchEvent(new Event("loadedmetadata"));
    expect(audio.play).not.toHaveBeenCalled();
    expect(audio.currentTime).toBe(25);
  });
  it("読み込み中に停止した曲の遅い結果を破棄する", async () => {
    const { audio, load } = fixture();
    let finish!: (blob: Blob) => void;
    const read = () => new Promise<Blob>(resolve => { finish = resolve; });
    const player = createLocalAudio(vi.fn(), read, () => audio);
    const pending = player.command(load);
    player.stop();
    finish(new Blob(["ID3"]));
    await pending;
    expect(audio.hasAttribute("src")).toBe(false);
  });
  it("音声データの読み込み中に変更した音量とミュートを読み込み完了後も維持する", async () => {
    const { player, audio, load, read, command } = fixture();
    let finish!: (blob: Blob) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = player.command(load);
    await command("volume", 25);
    await command("mute", 1);
    finish(new Blob(["ID3"]));
    await pending;
    expect(audio.volume).toBe(0.25);
    expect(audio.muted).toBe(true);
  });
  it("自動再生拒否を通知し、破棄済み音声のエラーを送らない", async () => {
    const { player, audio, load, events } = fixture();
    vi.mocked(audio.play).mockRejectedValue(new Error("blocked"));
    await player.command(load);
    await player.command({ target: "offscreen", type: "local-audio", generation: 1, cmd: "play" });
    expect(events).toContainEqual(expect.objectContaining({ event: "blocked" }));
    player.stop();
    const count = events.length;
    audio.dispatchEvent(new Event("error"));
    expect(events).toHaveLength(count);
  });
});
