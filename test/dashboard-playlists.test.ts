// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../src/core/constants";
import type { LocalData } from "../src/shared/storage";
import { defaultSettings } from "../src/shared/storage";
import { emptyFriendState } from "../src/shared/friends";
import { emptyPlaylists } from "../src/shared/playlists";
import type { Playlist } from "../src/shared/playlists";
import { aiSongTrack } from "../src/shared/ai-songs";

let container: HTMLDivElement;
let data: Partial<LocalData>;
let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
const sendMessage = vi.fn();
const first = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "ダミー曲一", artist: "ダミー", tags: [], durationSec: 100 };
const second = { id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "ダミー曲二", artist: "ダミー", tags: [], durationSec: 150 };
const playlist: Playlist = { id: "dummy-playlist", name: "お気に入り", tracks: [first, second], createdAt: 1, updatedAt: 2 };

beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  // happy-dom omits these browser event properties, which Preact uses to normalize event names.
  for (const name of ["ondragstart", "ondragend", "ondragover", "ondrop"]) Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: null });
  location.href = "http://localhost/dashboard.html";
  container = document.createElement("div"); container.id = "app"; document.body.append(container);
  const friendState = emptyFriendState();
  friendState.friends = [{ did: "dummy-friend", name: "友人", addedAt: 1, online: false }];
  friendState.libraries["dummy-friend"] = { tracks: [{ track: first, liked: true, plays: 1 }], receivedAt: 1, rev: 1 };
  data = { consent: { version: 1, decidedAt: 1, global: "share", autoImport: true, allSites: false },
    settings: defaultSettings, network: "online", friendState, migrations: { anonShareV1: true }, peersProtocol: PROTOCOL_VERSION,
    library: [{ track: first, liked: true, disliked: false, plays: 1, skips: 0, addedAt: 1, shared: false }],
    recommendations: [{ track: second, score: 1, likedBy: 1, reasons: [] }],
    playlists: { ...emptyPlaylists(), items: { [playlist.id]: structuredClone(playlist) } },
    mixes: [{ id: "dummy-mix", name: "みんなの曲", members: ["self", "dummy-friend"], trackKeys: ["dummy-key"], createdAt: 1, ai: false }],
    mixTracks: { "dummy-mix": { count: 20, tracks: { "dummy-key": first } } },
  };
  sendMessage.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", {
    runtime: { sendMessage }, identity: { getRedirectURL: () => "https://dummy.example.test/spotify" },
    storage: { local: { get: async () => structuredClone(data) }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});
afterEach(() => { render(null, container); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === text || item.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
async function click(text: string) { await act(async () => { button(text).click(); }); }
async function mount() { await act(async () => { await import("../src/dashboard/main"); }); await act(async () => { await Promise.resolve(); }); }
async function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); });
}

it("creates empty playlists and shows count, duration and update date", async () => {
  await mount(); await click("プレイリスト");
  expect(container.textContent).toContain("2 曲 ・ 4 分 10 秒");
  expect(container.textContent).toContain("更新");
  await click("新しいプレイリスト");
  expect(container.querySelector<HTMLInputElement>(".playlist-form input")!.maxLength).toBe(80);
  await click("作成");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-create", name: "" });
});

it("edits metadata, plays normally, shuffled and from a selected track, and duplicates", async () => {
  await mount(); await click("プレイリスト"); await click("お気に入り2 曲 ・ 4 分 10 秒更新 " + new Date(2).toLocaleString("ja-JP"));
  await edit(container.querySelector<HTMLInputElement>(".playlist-form input")!, "夜の曲");
  await edit(container.querySelector<HTMLTextAreaElement>(".playlist-form textarea")!, "説明");
  expect(container.querySelector<HTMLTextAreaElement>("textarea")!.maxLength).toBe(300);
  await click("名前と説明を保存");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-update", id: playlist.id, name: "夜の曲", description: "説明" });
  await click("プレイリストを再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "play", playbackTarget: "tab", source: `playlist:${playlist.id}` });
  await click("シャッフル再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "play", playbackTarget: "tab", source: `playlist:${playlist.id}`, shuffle: true });
  await act(async () => { container.querySelectorAll<HTMLButtonElement>(".playlist-tracks .actions button")[2].click(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "play", playbackTarget: "tab", source: `playlist:${playlist.id}`, index: 1 });
  await click("複製");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-duplicate", id: playlist.id });
});

it("reorders with Alt arrows and drag, removes a track and restores the authoritative deletion snapshot", async () => {
  await mount(); await click("プレイリスト");
  await act(async () => { container.querySelector<HTMLButtonElement>(".playlist-select")!.click(); });
  const handles = container.querySelectorAll<HTMLButtonElement>(".playlist-drag");
  await act(async () => { handles[1].dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, altKey: true, key: "ArrowUp" })); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-reorder", id: playlist.id, from: 1, to: 0 });
  const rows = container.querySelectorAll(".playlist-tracks li");
  await act(async () => { rows[0].dispatchEvent(new Event("dragstart", { bubbles: true })); rows[1].dispatchEvent(new Event("drop", { bubbles: true, cancelable: true })); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-reorder", id: playlist.id, from: 0, to: 1 });
  await click("削除");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-remove", id: playlist.id, index: 0 });
  const snapshot = { ...playlist, name: "最新の名前" };
  sendMessage.mockResolvedValue({ ok: true, id: playlist.id, playlist: snapshot, deletedAt: 300 });
  await click("プレイリストを削除"); await click("元に戻す");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-restore", playlist: snapshot, deletedAt: 300 });
});

it("shows a failed playlist restore in a separate alert while undo remains available", async () => {
  await mount(); await click("プレイリスト");
  await act(async () => { container.querySelector<HTMLButtonElement>(".playlist-select")!.click(); });
  sendMessage.mockResolvedValueOnce({ ok: true, playlist, deletedAt: 300 });
  await click("プレイリストを削除");
  sendMessage.mockResolvedValueOnce({ ok: false, error: "復元を保存できませんでした。" });
  await click("元に戻す");

  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("復元を保存できませんでした。");
  expect(alert?.closest(".snackbar")).toBeNull();
  expect(container.querySelector(".playlist-undo.snackbar")?.textContent).toContain("元に戻す");
  expect(button("元に戻す").disabled).toBe(false);

  await click("元に戻す");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector(".status.snackbar")?.textContent).toBe("プレイリストを元に戻しました。");
});

it.each(["ライブラリ", "おすすめ", "フレンド", "ミックス"])("adds tracks from %s and creates with a snapshot", async tab => {
  await mount(); await click(tab); await click("プレイリストに追加");
  const box = container.querySelector<HTMLInputElement>(".playlist-menu input[type=checkbox]")!;
  await act(async () => { box.click(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-add", id: playlist.id, tracks: [tab === "おすすめ" ? second : first] });
  await click("新しいプレイリスト"); await click("作成して追加");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-create", name: "", tracks: [tab === "おすすめ" ? second : first] });
});

it("saves a mix as a playlist and closes the picker with Escape", async () => {
  await mount(); await click("ミックス"); await click("プレイリストとして保存");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-save-mix", mixId: "dummy-mix" });
  await click("プレイリストに追加");
  await act(async () => { container.querySelector(".playlist-menu")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(container.querySelector(".playlist-menu")).toBeNull();
  expect(document.activeElement).toBe(button("プレイリストに追加"));
});

it.each(["ライブラリ", "おすすめ", "フレンド", "ミックス"])("adds tracks to either queue position from %s", async tab => {
  await mount();
  if (tab !== "ライブラリ") await click(tab);
  await click("次に再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-add", tracks: [tab === "おすすめ" ? second : first], next: true });
  await click("キューに追加");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-add", tracks: [tab === "おすすめ" ? second : first] });
});

it("adds a playlist track without replacing the playing queue", async () => {
  await mount(); await click("プレイリスト");
  await act(async () => { container.querySelector<HTMLButtonElement>(".playlist-select")!.click(); });
  await click("次に再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-add", tracks: [first], next: true });
});

it("offers queue insertion for saved AI audio", async () => {
  const song = { id: `ai:${"a".repeat(64)}`, title: "ダミー AI 曲", prompt: "", model: "dummy", mime: "audio/wav" as const, bytes: 12,
    partId: `f:${"a".repeat(64)}`, createdAt: 1, updatedAt: 1, visibility: "private" as const };
  data.aiSongs = { items: { [song.id]: song }, deleted: {} };
  await mount(); await click("AI で作曲");
  await click("キューに追加");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-add", tracks: [aiSongTrack(song)] });
});

it("marks aliased snapshots as already present and reports background duplicate validation", async () => {
  data.library![0].aliasKeys = ["yt:dummyOld001"];
  data.playlists!.items[playlist.id].tracks = [{ ...first, id: "yt:dummyOld001", youtubeId: "dummyOld001", title: "以前の曲名" }];
  sendMessage.mockResolvedValue({ ok: false, error: "すでに入っています" });
  await mount(); await click("ライブラリ"); await click("プレイリストに追加");
  const box = container.querySelector<HTMLInputElement>(".playlist-menu input[type=checkbox]")!;
  expect(box.checked).toBe(true);
  await act(async () => { box.click(); });
  expect(container.textContent).toContain("すでに入っています");
  expect(box.checked).toBe(true);
});
