// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { PlaylistsPanel } from "../src/dashboard/playlists";
import type { PlaylistSend } from "../src/dashboard/playlist-picker";
import { emptyPlaylists } from "../src/shared/playlists";
import { playlistTrackSnapshot } from "../src/shared/playlist-track";
import type { SmartPlaylist, SmartPlaylistStore } from "../src/shared/smart-playlists";
import type { LibraryEntry } from "../src/core/types";

let container: HTMLDivElement;
const send = vi.fn<PlaylistSend>();
const song = (id: string, liked: boolean): LibraryEntry => ({ track: { id, title: id, artist: "ダミー", tags: ["rock"] }, liked, disliked: false, plays: 2, skips: 0, addedAt: 1, shared: false });
const library = [song("dummy-one", true), song("dummy-two", false)];
const playlist: SmartPlaylist = { id: "dummy-smart", name: "いいねの棚", definition: { mode: "and", rules: [{ field: "liked", value: true }], sort: "added-desc", limit: 20 }, createdAt: 1, updatedAt: 2, visibility: "private" };
let store: SmartPlaylistStore;

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  send.mockReset().mockResolvedValue(true);
  store = { items: { [playlist.id]: structuredClone(playlist) }, deleted: {}, prunedBefore: 0 };
});
afterEach(() => { render(null, container); container.remove(); vi.restoreAllMocks(); });

async function mount() { await act(async () => render(h(PlaylistsPanel, { playlists: emptyPlaylists(), smartPlaylists: store, library, pending: false, send }), container)); }
function button(text: string) {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text);
  if (!found) throw new Error(`Missing ${text}`);
  return found;
}
async function click(text: string) { await act(async () => button(text).click()); }
async function input(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => { element.value = value; element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
async function detail() { await mount(); await act(async () => container.querySelector<HTMLButtonElement>(".playlist-select")!.click()); }

it("lists smart playlists beside ordinary playlists and computes current library matches", async () => {
  await mount();
  expect(container.textContent).toContain("1 件のプレイリスト");
  expect(container.querySelector(".smart-label")?.textContent).toBe("スマート");
  expect(container.querySelector(".playlist-select")?.textContent).toContain("1 曲 ・ 自分だけ");
  await act(async () => container.querySelector<HTMLButtonElement>(".playlist-select")!.click());
  expect(container.querySelectorAll(".playlist-tracks li")).toHaveLength(1);
  expect(container.querySelector(".playlist-tracks")?.textContent).toContain("dummy-one");
  await click("プレイリストを再生");
  expect(send).toHaveBeenCalledWith({ type: "play", source: "smart-playlist:dummy-smart" }, expect.any(String));
  await click("次に再生");
  expect(send).toHaveBeenCalledWith({ type: "queue-add", tracks: [playlistTrackSnapshot(library[0].track)], next: true }, expect.any(String));
  await click("この曲から再生");
  expect(send).toHaveBeenCalledWith({ type: "play", source: "smart-playlist:dummy-smart", trackId: library[0].track.id }, expect.any(String));
});

it("selects ordinary and smart playlists independently when their IDs coincide", async () => {
  const ordinary = { id: playlist.id, name: "通常の曲", tracks: [library[1].track], createdAt: 1, updatedAt: 1 };
  await act(async () => render(h(PlaylistsPanel, { playlists: { ...emptyPlaylists(), items: { [ordinary.id]: ordinary } }, smartPlaylists: store, library, pending: false, send }), container));
  expect(container.textContent).toContain("2 件のプレイリスト");
  expect(container.querySelector("#playlist-limit")).toBeNull();
  expect(button("新しいプレイリスト").hasAttribute("aria-describedby")).toBe(false);
  await act(async () => container.querySelectorAll<HTMLButtonElement>(".playlist-select")[1].click());
  expect(container.querySelector(".playlist-detail h2")?.textContent).toBe(ordinary.name);
  expect(container.querySelector(".smart-playlist-detail")).toBeNull();
  await click("一覧に戻る");
  await act(async () => container.querySelectorAll<HTMLButtonElement>(".playlist-select")[0].click());
  expect(container.querySelector(".smart-playlist-detail h2")?.textContent).toContain(playlist.name);
});

it("keeps the ordinary limit help tied to the ordinary playlist count", async () => {
  store.items = Object.fromEntries(Array.from({ length: 199 }, (_, index) => [`dummy-smart-${index}`, { ...playlist, id: `dummy-smart-${index}` }]));
  const ordinary = { id: "dummy-ordinary", name: "通常", tracks: [], createdAt: 1, updatedAt: 1 };
  await act(async () => render(h(PlaylistsPanel, { playlists: { ...emptyPlaylists(), items: { [ordinary.id]: ordinary } }, smartPlaylists: store, library, pending: false, send }), container));
  expect(container.textContent).toContain("200 件のプレイリスト");
  expect(button("新しいプレイリスト").disabled).toBe(false);
  expect(button("新しいプレイリスト").hasAttribute("aria-describedby")).toBe(false);
  expect(container.querySelector("#playlist-limit")).toBeNull();
});

it.each([
  ["playlists", "新しいプレイリスト", "スマートプレイリストを作成"],
  ["smartPlaylistsV1", "スマートプレイリストを作成", "新しいプレイリスト"],
] as const)("shows a %s read error and blocks only that store's creation", async (key, blocked, available) => {
  const error = "保存データを読み込めませんでした。元のデータを保護するため書き込みを停止しています。";
  await act(async () => render(h(PlaylistsPanel, { playlists: emptyPlaylists(), readErrors: { [key]: error }, pending: false, send }), container));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(error);
  expect(button(blocked).disabled).toBe(true);
  expect(button(available).disabled).toBe(false);
});

it("creates conditions with AND/OR, exclusions, numeric limits and sort controls", async () => {
  await mount(); await click("スマートプレイリストを作成");
  const form = container.querySelector<HTMLFormElement>(".smart-playlist-editor")!;
  await input(form.querySelector<HTMLInputElement>('input[maxlength="80"]')!, "夜の曲");
  await input(form.querySelector<HTMLSelectElement>("select")!, "or");
  await input(form.querySelector<HTMLSelectElement>(".smart-rule select")!, "tagNot");
  await input(form.querySelector<HTMLInputElement>(".smart-rule input")!, "live");
  await click("条件を追加");
  const rows = form.querySelectorAll(".smart-rule");
  await input(rows[1].querySelector<HTMLSelectElement>("select")!, "playsMin");
  await input(rows[1].querySelector<HTMLInputElement>("input")!, "3");
  await input(form.querySelector<HTMLSelectElement>(".smart-sort-limit select")!, "random");
  await input(form.querySelector<HTMLInputElement>(".smart-sort-limit input")!, "12");
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(send).toHaveBeenCalledWith({ type: "smart-playlist-create", name: "夜の曲", definition: { mode: "or", rules: [{ field: "tagNot", value: "live" }, { field: "playsMin", value: 3 }], sort: "random", limit: 12 } }, expect.any(String));
  expect(container.querySelector(".smart-playlist-editor")).toBeNull();
});

it("edits saved rules and keeps failed saves open", async () => {
  await detail(); await click("条件を編集");
  expect(container.querySelector<HTMLInputElement>('.smart-playlist-editor input[maxlength="80"]')?.value).toBe(playlist.name);
  send.mockResolvedValueOnce(false);
  await click("条件を保存");
  expect(container.querySelector(".smart-playlist-editor")).not.toBeNull();
  expect(send).toHaveBeenCalledWith({ type: "smart-playlist-update", id: playlist.id, name: playlist.name, definition: playlist.definition }, expect.any(String));
  await click("キャンセル");
  expect(container.querySelector(".smart-playlist-editor")).toBeNull();
});

it("restores the authoritative smart deletion snapshot", async () => {
  await detail();
  const snapshot = { ...playlist, name: "最新の名前" };
  send.mockImplementationOnce(async (_message, _success, result) => { result?.({ smartPlaylist: snapshot, deletedAt: 300 }); return true; });
  await click("プレイリストを削除");
  expect(container.querySelector(".playlist-undo")?.textContent).toContain(snapshot.name);
  await click("元に戻す");
  expect(send).toHaveBeenCalledWith({ type: "smart-playlist-restore", playlist: snapshot, deletedAt: 300 }, expect.any(String));
  expect(container.querySelector(".playlist-undo")).toBeNull();
});

it("offers every requested rule and prevents removal of the last condition", async () => {
  await mount(); await click("スマートプレイリストを作成");
  const select = container.querySelector<HTMLSelectElement>(".smart-rule select")!;
  expect([...select.options].map(option => option.value)).toEqual(["tag", "tagNot", "liked", "excludeDisliked", "playsMin", "playsMax", "addedWithinDays", "source", "title", "artist",
    "energyMin", "energyMax", "moodMin", "moodMax", "soundMin", "soundMax"]);
  expect(button("条件を削除").disabled).toBe(true);
  await input(select, "source");
  const selects = container.querySelectorAll<HTMLSelectElement>(".smart-rule select");
  expect([...selects[1].options].map(option => option.value)).toEqual(["youtube", "spotify", "ai"]);
});

it("edits axis rules as numbers, shows rules from newer versions read-only and keeps both unchanged", async () => {
  const definition = { mode: "and", sort: "added-desc", limit: 20, rules: [
    { field: "energyMin", value: 0.123456 }, { field: "tempoMin", value: 120 }, { field: "source", value: "local-file" }, { field: "liked", value: true },
  ] } as unknown as SmartPlaylist["definition"];
  store = { items: { [playlist.id]: { ...structuredClone(playlist), definition } }, deleted: {}, prunedBefore: 0 };
  await detail(); await click("条件を編集");
  const rows = [...container.querySelectorAll<HTMLElement>(".smart-rule")];
  expect(rows.map(row => row.querySelector(".smart-rule-fixed-text")?.textContent ?? null))
    .toEqual([null, "この版では使えない条件です (削除だけできます)", "この版では使えない条件です (削除だけできます)", null]);
  for (const row of rows.slice(1, 3)) expect(row.querySelectorAll("select, input")).toHaveLength(0);
  // The axis value shows two decimals but is stored unchanged until edited.
  const axis = rows[0].querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(axis.value).toBe("0.12");
  expect(axis.closest("label")!.textContent).toContain("エネルギー: 穏やか -1 ↔ +1 激しい");
  // A stored value off the 0.05 grid must not block saving.
  expect([axis.min, axis.max, axis.step]).toEqual(["-1", "1", "any"]);
  expect(axis.closest("form")!.checkValidity()).toBe(true);
  // Editing another rule leaves the other rules exactly as stored.
  await input(rows[3].querySelectorAll<HTMLSelectElement>("select")[1], "false");
  await click("条件を保存");
  expect(send).toHaveBeenLastCalledWith({ type: "smart-playlist-update", id: playlist.id, name: playlist.name,
    definition: { ...definition, rules: [...definition.rules.slice(0, 3), { field: "liked", value: false }] } }, expect.any(String));
  // They can only be removed.
  await click("条件を編集");
  await act(async () => container.querySelectorAll<HTMLElement>(".smart-rule")[1].querySelector<HTMLButtonElement>("button")!.click());
  await click("条件を保存");
  expect(send).toHaveBeenLastCalledWith({ type: "smart-playlist-update", id: playlist.id, name: playlist.name,
    definition: { ...definition, rules: [definition.rules[0], definition.rules[2], definition.rules[3]] } }, expect.any(String));
});

it("shows axis values outside -1..1 read-only and still saves other edits", async () => {
  const definition = { mode: "and", sort: "added-desc", limit: 20, rules: [
    { field: "energyMin", value: 1.5 }, { field: "moodMax", value: -2 }, { field: "soundMin", value: -1 }, { field: "liked", value: true },
  ] } as unknown as SmartPlaylist["definition"];
  store = { items: { [playlist.id]: { ...structuredClone(playlist), definition } }, deleted: {}, prunedBefore: 0 };
  await detail(); await click("条件を編集");
  const rows = [...container.querySelectorAll<HTMLElement>(".smart-rule")];
  expect(rows.map(row => row.querySelector(".smart-rule-fixed-text")?.textContent ?? null))
    .toEqual(["この版では使えない条件です (削除だけできます)", "この版では使えない条件です (削除だけできます)", null, null]);
  for (const row of rows.slice(0, 2)) {
    expect(row.querySelectorAll("select, input")).toHaveLength(0);
    expect(row.querySelector<HTMLButtonElement>("button")!.disabled).toBe(false);
  }
  expect(rows[2].querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe("-1.00");
  const form = container.querySelector<HTMLFormElement>(".smart-playlist-editor")!;
  await input(form.querySelector<HTMLInputElement>('input[maxlength="80"]')!, "Dummy renamed");
  // No hidden out-of-range field blocks the browser's own form check.
  expect(form.checkValidity()).toBe(true);
  await click("条件を保存");
  expect(send).toHaveBeenLastCalledWith({ type: "smart-playlist-update", id: playlist.id, name: "Dummy renamed", definition }, expect.any(String));
});
