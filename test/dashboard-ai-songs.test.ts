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
import en from "../public/_locales/en/messages.json";
import zhCN from "../public/_locales/zh_CN/messages.json";

let container: HTMLDivElement;
const sendMessage = vi.fn();
const onSettings = vi.fn();
const progressListeners = new Set<(message: unknown, sender: unknown) => void>();
let stored: Partial<LocalData> = {};
const id = `ai:${"a".repeat(64)}`;
const song: AiSong = { id, title: "作った曲", prompt: "穏やかな曲", model: "dummy-music", mime: "audio/wav", bytes: 12,
  partId: `f:${"a".repeat(64)}`, createdAt: 1, updatedAt: 2, visibility: "private" };

function data(enabled = true): LocalData {
  const ai = migrateAiSettings({ mode: enabled ? "http" : "none", baseUrl: "http://127.0.0.1:6478/v1", model: "dummy-music" });
  return { settings: { ...defaultSettings, ai }, library: [], peers: {}, recommendations: [],
    player: { queue: [], queueIndex: -1, source: "mix" }, onlinePeerIds: [], network: "offline", friendState: emptyFriendState(),
    mixes: [], mixTracks: {}, playlists: emptyPlaylists(), consent: { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    aiConsent: { at: 1, target: aiTarget(ai) }, aiSongs: { items: { [id]: song }, deleted: {} } };
}
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  sendMessage.mockReset().mockResolvedValue({ ok: true }); onSettings.mockReset();
  progressListeners.clear();
  vi.stubGlobal("chrome", { runtime: { id: "test-extension", getURL: (path: string) => `chrome-extension://test-extension/${path}`, sendMessage,
    onMessage: { addListener: (listener: (message: unknown, sender: unknown) => void) => progressListeners.add(listener), removeListener: (listener: (message: unknown, sender: unknown) => void) => progressListeners.delete(listener) } }, storage: { local: { get: vi.fn(async () => structuredClone(stored)), set: vi.fn(async () => {}) } } });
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
    requestId: expect.any(String),
    consentTarget: aiTarget(resolveAiTarget(stored.settings!, "composition")!), aiRevision: stored.settings!.ai.updatedAt });
  expect(container.textContent).toContain("作曲中");
  const requestId = sendMessage.mock.calls.find(([request]) => request.type === "ai-song-compose")![0].requestId;
  const progressEvent = { target: "dashboard", type: "ai-song-progress", requestId,
    progress: { stage: "downloading", progress: 0.5, bytesReceived: 8192 } };
  const sender = { id: "test-extension", url: "chrome-extension://test-extension/offscreen.html" };
  await act(async () => progressListeners.forEach(listener => listener({ ...progressEvent, requestId: "stale" }, sender)));
  expect(container.textContent).not.toContain("8,192 バイト");
  await act(async () => progressListeners.forEach(listener => listener(progressEvent, { ...sender, tab: { id: 1 } })));
  expect(container.textContent).not.toContain("8,192 バイト");
  await act(async () => progressListeners.forEach(listener => listener(progressEvent, sender)));
  expect(container.textContent).toContain("音声を受信中 · 50% · 8,192 バイト受信");
  await act(async () => progressListeners.forEach(listener => listener({ ...progressEvent,
    progress: { stage: "polling", progress: 75, bytesReceived: 0 } }, sender)));
  expect(container.textContent).toContain("作曲中 · 75% · 0 バイト受信");
  await click("キャンセル"); expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "ai-song-cancel" });
  await act(async () => finish({ ok: false, error: "遅れて届いたキャンセル結果" })); expect(container.textContent).toContain("キャンセルしました");
  expect(container.textContent).not.toContain("遅れて届いたキャンセル結果");
  await act(async () => progressListeners.forEach(listener => listener(progressEvent, sender)));
  expect(container.textContent).not.toContain("8,192 バイト");
});

it("shows metered music models in the picker and confirmation", async () => {
  await mount();
  sendMessage.mockResolvedValueOnce({ ok: true, models: ["custom-synth"], modelEntries: [{ id: "custom-synth", kind: "music", metered: true }] });
  await click("作曲モデルを取得");
  const select = container.querySelector<HTMLSelectElement>(".ai-song-form select")!;
  expect(select.textContent).toContain("custom-synth · 従量課金");
  await act(async () => { select.value = "custom-synth"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(container.textContent).toContain("従量課金モデルです");
  await prompt("曲");
  await act(async () => button("作曲する").click());
  expect(document.querySelector("dialog")?.textContent).toContain("従量課金モデルです。利用量に応じて料金がかかります。");
  await answerDialog(false);
});

it.each(["作曲モデルを取得", "作曲する"])("links to the mistl origin help after %s is refused", async action => {
  const extensionId = "cchepdchomekhaciimneaklbbkkjcghi";
  Object.assign(chrome.runtime, { id: extensionId });
  await mount();
  await prompt("夜に聴く曲");
  sendMessage.mockResolvedValueOnce({ ok: false, code: "MISTL_ORIGIN_NOT_ALLOWED", error: "untrusted upstream text" });
  await click(action);
  const status = container.querySelector('[role="status"]');
  expect(status?.textContent).toContain(`mistl の ai.api_allowed_origins に chrome-extension://${extensionId} を追加してください`);
  expect(status?.querySelector("a")?.getAttribute("href")).toBe("#settings/ai/mistl-origin");
  expect(status?.textContent).not.toContain("untrusted upstream text");
});

it.each(Object.entries({ en, zh_CN: zhCN }))("shows a song generation timeout in %s", async (locale, catalog) => {
  Object.assign(chrome, { i18n: { getUILanguage: () => locale } });
  await mount();
  await prompt("曲");
  sendMessage.mockResolvedValueOnce({ ok: false, code: "REQUEST_TIMEOUT", error: "作曲がタイムアウトしました。" });
  await click(catalog.aiSongsCompose.message);
  const status = container.querySelector('[role="status"]')?.textContent;
  expect(status).toBe(catalog.aiError_REQUEST_TIMEOUT.message);
  expect(status).not.toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}]/u);
});

it("preserves cached music kind and metered metadata before discovery", async () => {
  const value = data();
  value.settings.ai.providers[0].models = ["custom-synth", "music-looking-chat"];
  value.settings.ai.providers[0].modelInfo = {
    "custom-synth": { kind: "music", metered: true },
    "music-looking-chat": { kind: "chat" },
  };
  await mount(value);
  const select = container.querySelector<HTMLSelectElement>(".ai-song-form select")!;
  expect([...select.options].map(option => option.value)).toContain("custom-synth");
  expect([...select.options].map(option => option.value)).not.toContain("music-looking-chat");
  await act(async () => { select.value = "custom-synth"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(container.textContent).toContain("従量課金モデルです");
  await prompt("曲");
  await act(async () => button("作曲する").click());
  expect(document.querySelector("dialog")?.textContent).toContain("従量課金モデルです。利用量に応じて料金がかかります。");
  await answerDialog(false);
  expect(sendMessage).not.toHaveBeenCalled();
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

it("shows sanitized response structure and selectable model candidates", async () => {
  await mount();
  sendMessage.mockResolvedValueOnce({ ok: true, models: ["ace-step-1.5-turbo", "heartmula-oss-3b"] });
  await click("作曲モデルを取得");
  const select = container.querySelector<HTMLSelectElement>(".ai-song-form select")!;
  expect([...select.querySelectorAll("option")].map(option => option.value)).toEqual([
    "dummy-music",
    "ace-step-1.5-turbo",
    "heartmula-oss-3b",
  ]);
  await act(async () => {
    select.value = "heartmula-oss-3b";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(select.value).toBe("heartmula-oss-3b");
  await prompt("曲");
  sendMessage.mockResolvedValueOnce({ ok: false, error: "この AI の応答形式には対応していません", structure: { choices: "array" } });
  await click("作曲する");
  expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "ai-song-compose", model: "heartmula-oss-3b" }));
  expect(container.textContent).toContain("この AI の応答形式");
  expect(container.querySelector("pre")!.textContent).toContain('"array"');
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

it("preserves explicit composition task models and populates room music select options", async () => {
  for (const modelName of ["ace-step-1.5-turbo", "heartmula-oss-3b", "custom-synth-v2"]) {
    const value = data();
    const providerId = createProvider(value.settings.ai, "AI Network");
    patchProvider(value.settings.ai, providerId, { baseUrl: "mist-network://dummy-room" });
    value.settings.aiLocal = {
      tasks: { composition: { ref: { providerId, model: modelName }, reasoningEffort: "none" } },
      roomProvide: {},
      recentModels: [],
    };
    value.aiConsent = { at: 1, target: aiTarget(resolveAiTarget(value.settings, "composition")!) };
    value.aiStatus = {
      providers: [],
      rooms: {
        "dummy-room": {
          roomStatus: "online",
          providers: [{
            peerId: "peer-1",
            models: ["ace-step-1.5-turbo", "heartmula-oss-3b", "llama-chat"],
            modelInfo: {
              "ace-step-1.5-turbo": { kind: "music" },
              "heartmula-oss-3b": { kind: "music" },
              "llama-chat": { kind: "chat" },
            },
          }],
        },
      },
    };
    await mount(value);
    const select = container.querySelector<HTMLSelectElement>(".ai-song-form select")!;
    expect(select.value).toBe(modelName);
    const options = [...select.querySelectorAll("option")].map(item => item.value);
    expect(options).toContain("ace-step-1.5-turbo");
    expect(options).toContain("heartmula-oss-3b");
    expect(options).not.toContain("llama-chat");
  }
});

it("populates select from cached provider music models and disables select when no music models exist", async () => {
  const withCached = migrateAiSettings({ mode: "http", baseUrl: "http://127.0.0.1:6478/v1", model: "llama-chat" });
  withCached.providers[0].models = ["llama-chat", "ace-step-1.5-turbo", "heartmula-oss-3b"];
  const cachedData: LocalData = {
    ...data(),
    settings: { ...defaultSettings, ai: withCached },
    aiConsent: { at: 1, target: aiTarget(resolveAiTarget({ ai: withCached }, "composition")!) },
  };
  await mount(cachedData);
  const select = container.querySelector<HTMLSelectElement>(".ai-song-form select")!;
  expect(select.disabled).toBe(false);
  expect(select.value).toBe("ace-step-1.5-turbo");
  expect([...select.querySelectorAll("option")].map(item => item.value)).toEqual(["ace-step-1.5-turbo", "heartmula-oss-3b"]);

  const withoutCandidates = migrateAiSettings({ mode: "http", baseUrl: "http://127.0.0.1:6478/v1", model: "llama-chat" });
  const emptyData: LocalData = {
    ...data(),
    settings: { ...defaultSettings, ai: withoutCandidates },
    aiConsent: { at: 1, target: aiTarget(resolveAiTarget({ ai: withoutCandidates }, "composition")!) },
  };
  await mount(emptyData);
  const emptySelect = container.querySelector<HTMLSelectElement>(".ai-song-form select")!;
  expect(emptySelect.disabled).toBe(true);
  expect(emptySelect.value).toBe("");
  expect(emptySelect.textContent).toContain("作曲モデルを取得してください");
  expect(button("作曲する").disabled).toBe(true);
});
