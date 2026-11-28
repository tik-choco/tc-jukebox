import { describe, expect, it } from "vitest";
import { globalAiEnvelope, parseGlobalAiMessage, MAX_GLOBAL_AI_SONG_BYTES } from "../src/offscreen/global-ai-wire";
import { SONG_FRAGMENT_BYTES } from "../src/offscreen/ai-song-wire";
const gid = `g:${"a".repeat(22)}`;
const song = { gid, title: "曲", mime: "audio/mpeg", bytes: 3 };
describe("GLOBAL AI dedicated parser", () => {
  it("accepts only bounded catalog and fragment fields", () => {
    expect(parseGlobalAiMessage(JSON.stringify({ t: "gai-list", rev: 1, songs: [song] }))).toEqual({ t: "gai-list", rev: 1, songs: [song] });
    expect(parseGlobalAiMessage({ t: "gai-fetch", gid, offset: SONG_FRAGMENT_BYTES })).toBeDefined();
    expect(parseGlobalAiMessage({ t: "gai-chunk", gid, offset: 0, data: "SUQz" })).toBeDefined();
    expect(globalAiEnvelope('{"t":"list-req"}')).toBeUndefined();
  });
  it("rejects malformed types, controls, count, lengths and unwanted metadata", () => {
    for (const songs of [[{ ...song, title: "a\n" }], [{ ...song, title: "a".repeat(81) }], [{ ...song, bytes: MAX_GLOBAL_AI_SONG_BYTES + 1 }],
      [{ ...song, bytes: "3" }], [{ ...song, durationSec: Infinity }], [{ ...song, prompt: "secret" }], Array(9).fill(song), [{ ...song, gid: "ai:secret" }]]) {
      expect(parseGlobalAiMessage({ t: "gai-list", rev: 1, songs })).toBeUndefined();
    }
    expect(parseGlobalAiMessage({ t: "gai-list", rev: -1, songs: [] })).toBeUndefined();
    expect(parseGlobalAiMessage({ t: "gai-list-req", did: "secret" })).toBeUndefined();
    expect(parseGlobalAiMessage("a".repeat(65_537))).toBeUndefined();
  });
  it("rejects unaligned offsets and noncanonical or oversized base64", () => {
    for (const offset of [-1, 1, 0.5, MAX_GLOBAL_AI_SONG_BYTES]) expect(parseGlobalAiMessage({ t: "gai-fetch", gid, offset })).toBeUndefined();
    for (const data of ["", "%%%", "a===", "YR==", "YQ==\n", "A".repeat(SONG_FRAGMENT_BYTES * 4 / 3 + 4)]) {
      expect(parseGlobalAiMessage({ t: "gai-chunk", gid, offset: 0, data })).toBeUndefined();
    }
  });
});
