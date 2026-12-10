import { describe, expect, it } from "vitest";
import { AiSongResponseError, MAX_AI_AUDIO_BYTES, aiResponseStructure, detectAudioMime,
  filterMusicModels, isMusicJobModelName, isMusicModelName, musicModels,
  parseAiSongResponse, parseModelInfo, validateAiAudio } from "../src/shared/ai-song-response";

const bytes = (value: string) => Uint8Array.from(value, character => character.charCodeAt(0));
const base64 = (value: string) => btoa(value);
const response = (message: unknown) => ({ choices: [{ message }] });

describe("AI song audio validation", () => {
  it.each([
    ["ID3dummy", "audio/mpeg"], ["\xff\xfbdummy", "audio/mpeg"],
    ["RIFF....WAVEdummy", "audio/wav"], ["OggSdummy", "audio/ogg"],
    ["fLaCdummy", "audio/flac"], ["....ftypM4A ", "audio/mp4"],
  ])("recognizes magic bytes %s", (data, mime) => {
    expect(detectAudioMime(bytes(data))).toBe(mime);
    expect(validateAiAudio(bytes(data))).toBe(mime);
  });

  it.each(["", "RIFF", "RIFF....nope", "ftyp", "....ftyp", "dummy", "<html>dummy</html>", "\xff\xf1dummy", "\xff\xfbd"])("rejects unsupported and truncated bytes %s", data => {
    expect(detectAudioMime(bytes(data))).toBeUndefined();
    expect(() => validateAiAudio(bytes(data))).toThrow("errAiAudioUnsupportedFormat");
  });

  it("accepts exactly 32 MiB and refuses one byte more", () => {
    const maximum = new Uint8Array(MAX_AI_AUDIO_BYTES);
    maximum.set(bytes("ID3"));
    expect(validateAiAudio(maximum)).toBe("audio/mpeg");
    expect(() => validateAiAudio(new Uint8Array(MAX_AI_AUDIO_BYTES + 1))).toThrow("errAiAudioTooLarge");
  });
});

describe("AI song response parsing", () => {
  it.each([
    { audio: { data: base64("ID3dummy"), format: "wav" } },
    { content: [{ type: "audio", audio: { data: base64("ID3dummy") } }] },
    { content: [{ type: "output_audio", output_audio: { data: base64("ID3dummy") } }] },
    { content: [{ type: "output_audio", audio: { data: base64("ID3dummy") } }] },
    { content: [{ type: "input_audio", input_audio: { data: base64("ID3dummy") } }] },
    { content: [{ type: "audio", data: base64("ID3dummy") }] },
    { content: "音声 data:audio/mpeg;base64," + base64("ID3dummy") },
  ])("extracts supported response shape %#", message => {
    const audio = parseAiSongResponse(response(message));
    expect(audio.bytes).toEqual(bytes("ID3dummy"));
    expect(audio.mime).toBe("audio/mpeg");
  });

  it("rejects malformed base64 and non-audio bytes", () => {
    for (const data of ["!invalid!", "====", "A", base64("dummy")]) {
      expect(() => parseAiSongResponse(response({ audio: { data } }))).toThrow();
    }
  });

  it("accepts valid inline audio alongside an unusable candidate", () => {
    const raw = response({ audio: { data: "https://audio.example.invalid/demo" },
      content: [{ type: "audio", data: "!invalid!" }, { type: "output_audio", data: base64("OggS") }] });
    expect(parseAiSongResponse(raw)).toEqual({ bytes: bytes("OggS"), mime: "audio/ogg" });
    expect(() => parseAiSongResponse(response({ audio: { data: "https://audio.example.invalid/demo" } }))).toThrow("errAiSongUrlOnlyUnsupported");
  });

  it("bounds base64 before allocating decoded audio", () => {
    const oversized = "A".repeat(Math.ceil(MAX_AI_AUDIO_BYTES / 3) * 4 + 4);
    expect(() => parseAiSongResponse(response({ audio: { data: oversized } }))).toThrow("errAiAudioTooLarge");
  });

  it("explains URL-only responses without exposing the URL", () => {
    try { parseAiSongResponse(response({ content: "https://audio.example.invalid/private-dummy" })); }
    catch (error) {
      expect(error).toBeInstanceOf(AiSongResponseError);
      expect((error as Error).message).toBe("errAiSongUrlOnlyUnsupported");
      expect(JSON.stringify(error)).not.toContain("private-dummy");
    }
  });

  it("reports only bounded keys and types for unsupported shapes", () => {
    const raw = { choices: [{ message: { content: "private prompt", secret: 12345, enabled: true, extra: null } }] };
    expect(() => parseAiSongResponse(raw)).toThrow("errAiSongUnsupportedResponse");
    const structure = aiResponseStructure(raw);
    expect(structure).toContain('"content":"string"');
    expect(structure).toContain('"secret":"number"');
    expect(structure).not.toContain("private prompt");
    expect(structure).not.toContain("12345");
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    expect(aiResponseStructure(cyclic).length).toBeLessThan(200);
  });

  it("filters music candidates and retains manual model choice separately", () => {
    expect(musicModels(["dummy-chat", "dummy-Lyria", "dummy-music", "dummy-song", "dummy-Lyria", "ace-step-1.5-turbo", "heartmula-oss-3b"]))
      .toEqual(["dummy-Lyria", "dummy-music", "dummy-song", "ace-step-1.5-turbo", "heartmula-oss-3b"]);
    expect(isMusicModelName("ace-step-1.5-turbo")).toBe(true);
    expect(isMusicModelName("heartmula-oss-3b")).toBe(true);
    expect(isMusicJobModelName("ace-step-1.5-turbo")).toBe(true);
    expect(isMusicJobModelName("heartmula-oss-3b")).toBe(true);
    expect(isMusicJobModelName("google/lyria-3-pro")).toBe(false);
  });

  it("parses bounded modelInfo safely and filters music models by kind first", () => {
    const oversized: Record<string, unknown> = {};
    for (let i = 0; i < 300; i++) oversized[`model-${String(i).padStart(3, "0")}`] = { kind: "music" };
    expect(Object.keys(parseModelInfo(oversized))).toHaveLength(256);

    const polluted = JSON.parse('{"__proto__":{"kind":"music"},"constructor":{"kind":"music"},"b-model":{"kind":"music","metered":true},"a-model":{"kind":"BadKind","metered":"yes"},"c-model":{"kind":"chat"},"unlisted":{"kind":"music"}}');
    expect(parseModelInfo(polluted, ["a-model", "b-model", "c-model"])).toEqual({
      "b-model": { kind: "music", metered: true },
      "c-model": { kind: "chat" },
    });

    expect(filterMusicModels([
      { id: "custom-synth", kind: "music" },
      { id: "lyria-chat", kind: "chat" },
      { id: "video-music", kind: "video" },
      { id: "ace-step-1.5-turbo" },
      { id: "heartmula-oss-3b" },
      { id: "custom-synth", kind: "chat" },
    ])).toEqual(["custom-synth", "ace-step-1.5-turbo", "heartmula-oss-3b"]);
  });
});
