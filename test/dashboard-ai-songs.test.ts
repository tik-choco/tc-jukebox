// @vitest-environment happy-dom
import { answerDialog } from "./confirm-fixture";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { AiSongsPanel } from "../src/dashboard/ai-songs";
import { aiSongPreferencePrompt } from "../src/shared/ai-song-prompt";
import { aiTarget } from "../src/shared/ai-consent";
import { migrateAiSettings, resolveAiTarget } from "../src/shared/ai-config";
import { createProvider, patchProvider } from "@tik-choco/mistai/llm-config";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import type { AiSong } from "../src/shared/ai-songs";
import { emptyFriendState } from "../src/shared/friends";
import { emptyPlaylists } from "../src/shared/playlists";

let container: HTMLDivElement;
const sendMessage = vi.fn();
const onSettings = vi.fn();
let stored: Partial<LocalData> = {};
const id = `ai:${"a".repeat(64)}`;
const song: AiSong = { id, title: "作った曲", prompt: "穏やかな曲", model: "dummy-music", mime: "audio/wav", bytes: 12,
  partId: `f:${"a".repeat(64)}`, createdAt: 1, updatedAt: 2, visibility: "private" };

function data(enabled = true): LocalData {
  const ai = migrateAiSettings({ mode: enabled ? "http" : "none", baseUrl: "http://127.0.0.1:6478/v1", model: "dummy-music" });
  return { settings: { ...defaultSettings, ai }, library: [], peers: {}, recommendations: [], overlayVisibilityTokens: {},
    player: { queue: [], queueIndex: -1, source: "mix" }, onlinePeerIds: [], network: "offline", friendState: emptyFriendState(),
    mixes: [], mixTracks: {}, playlists: emptyPlaylists(), consent: { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    aiConsent: { at: 1, target: aiTarget(ai) }, aiSongs: { items: { [id]: song }, deleted: {} } };
}
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  sendMessage.mockReset().mockResolvedValue({ ok: true }); onSettings.mockReset();
  vi.stubGlobal("chrome", { runtime: { sendMessage }, storage: { local: { get: vi.fn(async () => structuredClone(stored)), set: vi.fn(async () => {}) } } });
});
afterEach(() => { render(null, container); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount(value = data()) { stored = value; await act(async () => render(createElement(AiSongsPanel, { data: value, onSettings, playlistAction: () => "プレイリストに追加" }), container)); }
function button(text: string) { return [...container.querySelectorAll("button")].find(item => item.textContent === text)!; }
async function click(text: string, accepted = true) { await act(async () => { button(text).click(); }); if (document.querySelector("dialog")) await answerDialog(accepted); }
async function prompt(value: string) { await act(async () => {
  const textarea = container.querySelector("textarea")!; textarea.value = value; textarea.dispatchEvent(new Event("input", { bubbles: true }));
}); }

it("guides unconfigured or unconsented AI users to settings and keeps composition disabled", async () => {
  await mount(data(false));
  expect(container.textContent).toContain("AI が未設定"); expect(button("作曲する").disabled).toBe(true);
  await click("AI の設定を開く"); expect(onSettings).toHaveBeenCalledOnce();
  const unconsented = data(); delete unconsented.aiConsent;
  await mount(unconsented); expect(container.textContent).toContain("現在の接続先への AI 送信に同意");
  expect(button("作曲モデルを取得").disabled).toBe(true);
});

it("builds an editable preference suggestion locally without a request", async () => {
  await mount(); await click("自分の好みから作る");
  expect(container.querySelector("textarea")!.value).toContain("オリジナル曲");
  expect(container.querySelector("textarea")!.maxLength).toBe(500); expect(sendMessage).not.toHaveBeenCalled();
  const library = [{ track: { id: "dummy", title: "dummy", artist: "", tags: ["chill", "jazz"] }, liked: true, disliked: false, plays: 0, skips: 0, addedAt: 1, shared: false }];
  expect(aiSongPreferencePrompt(library)).toContain("chill、jazz");
  expect(aiSongPreferencePrompt(library).length).toBeLessThanOrEqual(500);
  const aliases = ["lofi", "lo-fi", "rnb"].map((tag, index) => ({ ...library[0],
    track: { ...library[0].track, id: `dummy-alias-${index}`, tags: [tag] } }));
  expect(aiSongPreferencePrompt(aliases)).toContain("好きなタグは lo-fi、r&b です。");
  expect(aliases[0].track.tags).toEqual(["lofi"]);
  const duplicate = [{ ...library[0], track: { ...library[0].track, tags: ["lofi", "lo-fi", "jazz", "Custom Mood", "constructor"] } }];
  expect(aiSongPreferencePrompt(duplicate)).toContain("好きなタグは constructor、Custom Mood、jazz、lo-fi です。");
  const compound = [{ ...library[0], track: { ...library[0].track, tags: ["R&B/Soul", "rnb", "Custom/Mood"] } }];
  expect(aiSongPreferencePrompt(compound)).toContain("好きなタグは Custom/Mood、r&b、soul です。");
});

it("confirms the exact submitted prompt, shows progress, and allows cancelling", async () => {
  await mount(); await prompt("夜に聴く穏やかな曲");
  let finish: (value: unknown) => void = () => {};
  sendMessage.mockImplementation(request => request.type === "ai-song-compose" ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ ok: true }));
  await act(async () => { button("作曲する").click(); });
  expect(document.querySelector("dialog")?.textContent).toContain("夜に聴く穏やかな曲");
  await answerDialog(true);
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "ai-song-compose", prompt: "夜に聴く穏やかな曲", model: "dummy-music",
    consentTarget: aiTarget(resolveAiTarget(stored.settings!, "composition")!), aiRevision: stored.settings!.ai.updatedAt });
  expect(container.textContent).toContain("作曲中");
  await click("キャンセル"); expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "ai-song-cancel" });
  await act(async () => finish({ ok: false, error: "遅れて届いたキャンセル結果" })); expect(container.textContent).toContain("キャンセルしました");
  expect(container.textContent).not.toContain("遅れて届いたキャンセル結果");
});

it("does not send when the connection changes while the confirmation is open", async () => {
  await mount(); await prompt("夜に聴く穏やかな曲");
  await act(async () => { button("作曲する").click(); });
  stored = { ...stored, settings: { ...stored.settings!, ai: { ...stored.settings!.ai,
    providers: stored.settings!.ai.providers.map(provider => ({ ...provider, baseUrl: "https://changed.example.test/v1" })) } } };
  await answerDialog(true);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(container.textContent).toContain("確認中に接続先が変わったため送信しませんでした");
  await act(async () => { button("作曲モデルを取得").click(); });
  await answerDialog(true);
  expect(sendMessage).not.toHaveBeenCalled();
});

it("confirms the composition task destination instead of the default connection", async () => {
  const value = data();
  const providerId = createProvider(value.settings.ai, "ダミーの作曲先");
  patchProvider(value.settings.ai, providerId, { baseUrl: "http://localhost:9000/v1" });
  value.settings.aiLocal = { tasks: { composition: { ref: { providerId, model: "dummy-song" }, reasoningEffort: "none" } }, roomProvide: {}, recentModels: [] };
  value.aiConsent = { at: 1, target: aiTarget(resolveAiTarget(value.settings, "composition")!) };
  await mount(value); await prompt("ダミーの曲");
  await act(async () => { button("作曲する").click(); });
  expect(document.querySelector("dialog")?.textContent).toContain("http://localhost:9000/v1");
  expect(document.querySelector("dialog")?.textContent).toContain("dummy-song");
  await answerDialog(true);
  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "ai-song-compose", model: "dummy-song",
    consentTarget: value.aiConsent.target }));
});

it("blocks composition after a task revision changes during confirmation", async () => {
  await mount(); await prompt("ダミーの曲");
  await act(async () => { button("作曲する").click(); });
  stored.settings = { ...stored.settings!, ai: { ...stored.settings!.ai, updatedAt: "dummy-changed-revision" } };
  await answerDialog(true);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(container.textContent).toContain("確認中に接続先が変わった");
});

it("does not compose when confirmation is cancelled", async () => {
  await mount(); await prompt("曲"); await click("作曲する", false); expect(sendMessage).not.toHaveBeenCalled();
});

it("shows sanitized response structure and model candidates", async () => {
  await mount(); sendMessage.mockResolvedValueOnce({ ok: true, models: ["dummy-music"] }); await click("作曲モデルを取得");
  expect(container.querySelector("datalist option")!.getAttribute("value")).toBe("dummy-music");
  await prompt("曲"); sendMessage.mockResolvedValueOnce({ ok: false, error: "この AI の応答形式には対応していません", structure: { choices: "array" } });
  await click("作曲する"); expect(container.textContent).toContain("この AI の応答形式"); expect(container.querySelector("pre")!.textContent).toContain('"array"');
});

it("shows backup state and sends per-song playback, rename, library, sharing and deletion requests", async () => {
  const value = data(); value.aiSongBackup = { [id]: { updatedAt: 2, status: "synced" } };
  await mount(value); expect(container.textContent).toContain("同期済み"); expect(container.textContent).toContain("受信済みのデータを消せる保証はありません");
  await click("再生"); expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "ai-song-play", id });
  await click("ライブラリに追加"); expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "ai-song-add-library", id });
  await act(async () => { const field = container.querySelector<HTMLInputElement>(".ai-song-row input")!; field.value = "変更した曲"; field.dispatchEvent(new Event("input", { bubbles: true })); });
  await click("名前を変更"); expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "ai-song-rename", id, title: "変更した曲" });
  await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "ai-song-visibility", id, visibility: "friends" });
  await click("削除"); expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "ai-song-delete", id });
  value.aiSongBackup = { [id]: { updatedAt: 2, status: "too-large" } }; await mount(value); expect(container.textContent).toContain("バックアップできません");
});

it("marks received songs with the friend name and excludes re-sharing controls", async () => {
  const value = data(); value.aiSongs = { items: { [id]: { ...song, source: { did: "dummy", name: "友人", id } } }, deleted: {} };
  await mount(value); expect(container.textContent).toContain("フレンドの AI 曲 (友人さん)"); expect(container.querySelector('input[type="checkbox"]')).toBeNull();
});

it("keeps AI audio when its irreversible deletion is cancelled", async () => {
  await mount();
  await act(async () => { button("削除").click(); });
  expect(document.querySelector("dialog")?.textContent).toContain("音声も削除");
  expect(sendMessage).not.toHaveBeenCalled();
  await answerDialog(false);
  expect(sendMessage).not.toHaveBeenCalled();
});

it("contacts no provider when composition model retrieval is cancelled", async () => {
  await mount();
  await click("作曲モデルを取得", false);
  expect(sendMessage).not.toHaveBeenCalled();
});
