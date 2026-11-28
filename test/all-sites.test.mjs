import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { syncAllSites } from "../src/background/all-sites";

const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
const contains = vi.fn();
const remove = vi.fn(async () => true);
const getRegisteredContentScripts = vi.fn();
const registerContentScripts = vi.fn(async () => {});
const updateContentScripts = vi.fn(async () => {});
const unregisterContentScripts = vi.fn(async () => {});

beforeEach(() => {
  vi.clearAllMocks();
  contains.mockResolvedValue(true);
  getRegisteredContentScripts.mockResolvedValue([]);
  vi.stubGlobal("chrome", {
    permissions: { contains, remove },
    runtime: { getManifest: () => manifest },
    scripting: { getRegisteredContentScripts, registerContentScripts, updateContentScripts, unregisterContentScripts },
  });
});
afterEach(() => vi.unstubAllGlobals());

it("静的注入は対象の音楽サイトに限定し、任意の全サイト権限を宣言する", () => {
  const overlay = manifest.content_scripts.find(script => script.js.includes("overlay.js"));
  expect(overlay.matches).toHaveLength(7);
  expect(overlay.matches).not.toContain("<all_urls>");
  expect(overlay.matches).toContain("https://www.youtube.com/*");
  expect(manifest.optional_host_permissions).toContain("<all_urls>");
  expect(manifest.permissions).toContain("scripting");
  expect(manifest.permissions).not.toContain("tabs");
});

it("許可済みのオン操作で静的注入と重複しない全サイトスクリプトを登録する", async () => {
  expect(await syncAllSites(true)).toBe(true);
  expect(registerContentScripts).toHaveBeenCalledWith([expect.objectContaining({
    matches: ["<all_urls>"], js: ["overlay.js"],
    excludeMatches: manifest.content_scripts[0].matches,
  })]);
});

it("オフ操作で登録を解除し任意権限を削除する", async () => {
  getRegisteredContentScripts.mockResolvedValue([{ id: "tc-jukebox-all-sites" }]);
  expect(await syncAllSites(false)).toBe(false);
  expect(unregisterContentScripts).toHaveBeenCalledWith({ ids: ["tc-jukebox-all-sites"] });
  expect(remove).toHaveBeenCalledWith({ origins: ["<all_urls>"] });
});

it("起動時に取り消された権限の古い登録を解除する", async () => {
  contains.mockResolvedValue(false);
  getRegisteredContentScripts.mockResolvedValue([{ id: "tc-jukebox-all-sites" }]);
  expect(await syncAllSites(true)).toBe(false);
  expect(unregisterContentScripts).toHaveBeenCalledTimes(1);
  expect(registerContentScripts).not.toHaveBeenCalled();
});

it("起動時に既存の登録を最新の除外設定へ更新する", async () => {
  getRegisteredContentScripts.mockResolvedValue([{ id: "tc-jukebox-all-sites" }]);
  expect(await syncAllSites(true)).toBe(true);
  expect(updateContentScripts).toHaveBeenCalledTimes(1);
  expect(registerContentScripts).not.toHaveBeenCalled();
});
