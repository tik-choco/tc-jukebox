import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { parseSpotifyFlag, spotifyManifestProblems, stripSpotifyFromManifest } from "../scripts/spotify-flag.mjs";

const source = JSON.parse(await readFile(new URL("../public/manifest.json", import.meta.url), "utf8"));

test("TCJB_SPOTIFY は未設定・空文字で無効、on/off と 1/0・true/false を受け付ける", () => {
  expect(parseSpotifyFlag(undefined)).toBe(false);
  expect(parseSpotifyFlag("")).toBe(false);
  for (const value of ["on", "1", "true", "ON", "True"]) expect(parseSpotifyFlag(value)).toBe(true);
  for (const value of ["off", "0", "false", "OFF"]) expect(parseSpotifyFlag(value)).toBe(false);
});

test.each(["yes", "enabled", " ", "2", "spotify"])("TCJB_SPOTIFY の不正値 %j はビルドを失敗させる", (value) => {
  expect(() => parseSpotifyFlag(value)).toThrow("TCJB_SPOTIFY は on / off");
});

test("無効ビルドの manifest から identity・Spotify のホスト・content script の一致先を除く", () => {
  expect(spotifyManifestProblems(source).length).toBeGreaterThan(0);
  const stripped = stripSpotifyFromManifest(source);
  expect(spotifyManifestProblems(stripped)).toEqual([]);
  expect(stripped.permissions).not.toContain("identity");
  expect(stripped.permissions).toContain("storage");
  expect(stripped.host_permissions).toContain("https://www.youtube.com/*");
  expect(stripped.host_permissions).toContain("https://itunes.apple.com/*");
  expect(JSON.stringify(stripped)).not.toMatch(/spotify/i);
  expect(stripped.content_scripts.map((script) => script.js)).toEqual(source.content_scripts.map((script) => script.js));
  // The source manifest keeps the full set.
  expect(source.permissions).toContain("identity");
  expect(source.host_permissions).toContain("https://api.spotify.com/*");
});
