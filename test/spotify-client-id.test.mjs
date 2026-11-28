import { expect, test } from "vitest";
import { validateSpotifyClientId } from "../scripts/spotify-client-id.mjs";

const dummyClientId = "0123456789abcdef0123456789abcdef";

test("Spotify Client ID は未設定または空文字でビルドできる", () => {
  expect(validateSpotifyClientId()).toBe("");
  expect(validateSpotifyClientId("")).toBe("");
});

test("32 桁の 16 進文字だけを組み込み Client ID に使う", () => {
  expect(validateSpotifyClientId(dummyClientId)).toBe(dummyClientId);
  expect(validateSpotifyClientId(dummyClientId.toUpperCase())).toBe(dummyClientId.toUpperCase());
});

test.each([
  "dummy", dummyClientId.slice(1), dummyClientId + "0", "g".repeat(32),
  ` ${dummyClientId}`, `${dummyClientId}\n`, null, 123,
])("形式不正の Client ID は値をエラーに含めず拒否する (%#)", (value) => {
  expect(() => validateSpotifyClientId(value)).toThrow(
    "TCJB_SPOTIFY_CLIENT_ID は 32 桁の 16 進文字で設定してください。",
  );
});
