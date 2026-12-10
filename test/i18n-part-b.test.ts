// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { MistaiError } from "@tik-choco/mistai";
import { createAiComposition } from "../src/offscreen/ai-composition";
import { createAiSongRpc } from "../src/offscreen/ai-song-rpc";
import { AiConsentRequiredError, formatAiError, MistlOriginNotAllowedError } from "../src/shared/ai-errors";
import { aiTarget } from "../src/shared/ai-consent";
import { defaultAiSettings } from "../src/shared/ai-config";
import { AiSongResponseError, validateAiAudio } from "../src/shared/ai-song-response";
import { readAiSongs } from "../src/shared/ai-songs";
import { buildTaggingMessages, parseTaggingResponse } from "../src/shared/ai-tagging";
import { aiErrorReply, AppError, appErrorReply, CompositionAppError, formatAppError } from "../src/shared/app-error";
import { CONSENT_VERSION } from "../src/shared/consent";
import { localizedError, localizedMessage } from "../src/shared/localized-message";
import { SpotifyApiError, spotifyLoginLocalizedError } from "../src/shared/spotify";
import { assertPlaylistStoreReadable, PlaylistReadError } from "../src/shared/storage";
import { VaultSettingsPanel } from "../src/dashboard/vault-settings";
import { createVaultProxy } from "../src/dashboard/vault-proxy";
import { VaultView } from "@tik-choco/mistvault";
import { vaultLocal } from "./vault-fixtures";

vi.mock("../src/dashboard/vault-proxy", () => ({
  createVaultProxy: vi.fn(),
}));

let locale: string | undefined = "ja";

beforeEach(() => {
  locale = "ja";
  vi.stubGlobal("chrome", {
    i18n: { getUILanguage: () => locale },
    runtime: { id: "ext-test-id", sendMessage: vi.fn().mockResolvedValue({ ok: true }) },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Stage 4 (#9 Part B) structured errors & i18n formatting", () => {
  it.each([
    ["ja", "曲が見つかりません。", "AI の作曲応答を取得できませんでした。 (HTTP 502) 選択したモデルが見つかりません。", "プレイリストが見つかりませんでした。", "文字列は 1〜40 文字で指定してください。"],
    ["en", "Track not found.", "Could not get a composition response from AI. (HTTP 502) The selected model was not found.", "Playlist not found.", "Enter text between 1 and 40 characters long."],
    ["zh_CN", "找不到曲目。", "未能从 AI 获取作曲响应。(HTTP 502) 未找到所选模型。", "未找到播放列表。", "请输入 1 至 40 个字符。"],
  ] as const)("formats AppError, CompositionAppError, and LocalizedError in %s", (lang, audioMsg, compMsg, playlistMsg, smartMsg) => {
    locale = lang;
    expect(formatAppError(new AppError("errLocalAudioNotFound"))).toBe(audioMsg);
    expect(formatAppError(new CompositionAppError("errAiCompositionNoResponseStatus", "errAiReqModelNotFound", 502))).toBe(compMsg);
    expect(formatAppError(localizedError("playlistsPlaylistNotFound"))).toBe(playlistMsg);
    expect(formatAppError(localizedError("vaultErrorSmartText", 40))).toBe(smartMsg);
    expect(formatAppError(new AiSongResponseError({ choices: [] }))).toBe(localizedMessage("errAiSongUnsupportedResponse"));
    expect(formatAppError({ ok: false, errorCode: "errAiCompositionNoResponseStatus", errorParams: [502], errorDetailCode: "errAiReqModelNotFound", error: "errAiCompositionNoResponseStatus" })).toBe(compMsg);
  });

  it("formats MistaiError, MistlOriginNotAllowedError, AiConsentRequiredError, and raw legacy Japanese strings without migration", () => {
    locale = "en";
    expect(formatAppError(new MistaiError("PROVIDER_NOT_FOUND", ""))).toBe(localizedMessage("aiError_PROVIDER_NOT_FOUND"));
    expect(formatAppError(new MistlOriginNotAllowedError())).toBe(formatAiError(new MistlOriginNotAllowedError()));
    expect(formatAppError(new AiConsentRequiredError())).toBe(localizedMessage("aiError_AI_CONSENT_REQUIRED"));

    // Saved legacy raw Japanese error strings must pass through intact in any UI locale without migration.
    const legacyError = "AI の応答を取得できませんでした。";
    expect(formatAppError({ ok: false, error: legacyError })).toBe(legacyError);
    expect(formatAppError(legacyError)).toBe(legacyError);

    // Invalid or empty replies fall back cleanly in the active UI locale.
    expect(formatAppError({ ok: false, error: "" }, "dashboardFailed")).toBe("The operation failed.");
    expect(formatAppError(new Error(""), "popupActionFailed")).toBe("The action failed.");
  });

  it("serializes offscreen and shared errors cleanly even when chrome.i18n is undefined", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn() } });

    expect(appErrorReply(new CompositionAppError("errAiCompositionNoResponseStatus", "errAiReqUnauthorized", 401), "errAiResponseFailed")).toEqual({
      ok: false,
      errorCode: "errAiCompositionNoResponseStatus",
      errorParams: [401],
      errorDetailCode: "errAiReqUnauthorized",
      error: "errAiCompositionNoResponseStatus",
    });
    expect(aiErrorReply(new MistlOriginNotAllowedError(), "errAiResponseFailed")).toEqual({
      ok: false,
      code: "MISTL_ORIGIN_NOT_ALLOWED",
      error: "MISTL_ORIGIN_NOT_ALLOWED",
    });
    expect(appErrorReply(new Error("errLocalAudioNotFound"), "errActionFailed")).toEqual({
      ok: false,
      errorCode: "errLocalAudioNotFound",
      error: "errLocalAudioNotFound",
    });

    expect(() => readAiSongs({ items: "bad" }, true)).toThrow("errAiSongsVaultFormat");
    expect(() => parseTaggingResponse("not json", 1)).toThrow("errAiJsonResponse");
    expect(() => buildTaggingMessages([])).toThrow("errAiBatchCount");
    expect(() => validateAiAudio(new Uint8Array([1, 2, 3]))).toThrow("errAiAudioUnsupportedFormat");

    const ai = { ...defaultAiSettings, mode: "room" as const, roomId: "room-1", model: "" };
    const composition = createAiComposition({
      getData: () => ({ settings: { ai }, consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false }, aiConsent: { at: 1, target: aiTarget(ai) } }),
    });
    await expect(composition.start("model", "")).rejects.toThrow("errAiPromptLength");

    const rpc = createAiSongRpc(() => true, async () => {});
    const reply = await rpc.handle({ target: "offscreen", type: "ai-song-cancel", requestId: "missing" });
    expect(reply).toEqual({ ok: true });
    // Now restore chrome.i18n and verify the UI formats offscreen-produced codes in Chinese.
    vi.stubGlobal("chrome", { i18n: { getUILanguage: () => "zh_CN" } });
    expect(formatAppError(appErrorReply(new AppError("errAiPromptLength"), "errAiSongOperationFailed"))).toBe("请输入 1 至 500 个字符的作曲提示词。");
  });

  it("formats multi-line combined Vault view errors line by line in VaultSettingsPanel", async () => {
    locale = "en";
    const view: VaultView = {
      mode: "auto", appEnabled: true, room: "auto-room", autoRoom: "auto-room", hasCode: false,
      status: "error", error: "vaultErrorSnapshot\nvaultErrorSmartRestore",
      savedAt: 0, restoredAt: 0, lastSeq: 0, parts: { stored: 0, pending: 0, omitted: 0 },
    };
    vi.mocked(createVaultProxy).mockReturnValue({
      getView: () => view,
      subscribe: () => () => {},
      refresh: async () => {},
      enable: async () => {},
      disable: async () => {},
      configure: async () => true,
      setAppEnabled: async () => {},
      saveNow: async () => {},
      restoreNow: async () => {},
      revealCode: async () => null,
      importCode: async () => false,
      dispose: () => {},
    });

    const host = document.createElement("div");
    await act(async () => {
      render(h(VaultSettingsPanel, { active: true }), host);
      await Promise.resolve();
    });
    expect(host.querySelector("#vault-status")?.textContent).toBe(
      `${localizedMessage("vaultErrorSnapshot")}\n${localizedMessage("vaultErrorSmartRestore")}`,
    );
  });

  it("preserves PlaylistReadError and SpotifyApiError across locales via LocalizedError", () => {
    for (const [lang, expectedPlaylist] of [
      ["ja", "プレイリストの保存データを読み込めませんでした。"],
      ["en", "Could not read saved playlists."],
      ["zh_CN", "无法读取已保存的播放列表。"],
    ] as const) {
      locale = lang;
      let thrown: unknown;
      try {
        assertPlaylistStoreReadable({ ...vaultLocal(), playlistReadErrors: { playlists: `${localizedMessage("vaultErrorPlaylistRead")} detail` } }, "playlists");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PlaylistReadError);
      expect((thrown as PlaylistReadError).code).toBe("vaultErrorPlaylistRead");
      expect((thrown as Error).message).toContain(expectedPlaylist);
      expect(formatAppError(thrown)).toBe(localizedMessage("vaultErrorPlaylistRead"));

      const spotifyErr = spotifyLoginLocalizedError(new SpotifyApiError(401));
      expect(spotifyErr.code).toBe("spotifySpotifyAuthorizationExpiredReconnectInSettings");
      expect(formatAppError(spotifyErr)).toBe(localizedMessage("spotifySpotifyAuthorizationExpiredReconnectInSettings"));
    }
  });
});
