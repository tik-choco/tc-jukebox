// @vitest-environment happy-dom
import { answerDialog } from "./confirm-fixture";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { AiSongsPanel } from "../src/dashboard/ai-songs";
import { GlobalAiSongs } from "../src/dashboard/global-ai-songs";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import type { AiSong } from "../src/shared/ai-songs";
import { MAX_GLOBAL_AI_SONG_BYTES } from "../src/shared/global-ai";
import { emptyFriendState } from "../src/shared/friends";
import { emptyPlaylists } from "../src/shared/playlists";

let container: HTMLDivElement;
const sendMessage = vi.fn();
const song: AiSong = { id: `ai:${"a".repeat(64)}`, title: "自作曲", prompt: "dummy", model: "dummy", mime: "audio/wav", bytes: 12,
  partId: `f:${"a".repeat(64)}`, createdAt: 1, updatedAt: 2, visibility: "private" };
const offer = { peer: "dummy-peer", gid: `g:${"a".repeat(22)}`, title: "<img src=x onerror=alert(1)>", mime: "audio/wav" as const, bytes: 12, durationSec: 125 };

function data(global: "off" | "receive" | "share" = "share", item: AiSong = song): LocalData {
  return { settings: defaultSettings, library: [], peers: {}, recommendations: [], overlayVisibilityTokens: {},
    player: { queue: [], queueIndex: -1, source: "mix" }, onlinePeerIds: [], network: "online", friendState: emptyFriendState(),
    mixes: [], mixTracks: {}, playlists: emptyPlaylists(), consent: { version: 1, decidedAt: 1, global, autoImport: false, allSites: false },
    aiSongs: { items: { [item.id]: item }, deleted: {} } };
}
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  sendMessage.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", { runtime: { sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } } });
});
afterEach(() => { render(null, container); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount(value = data()) {
  await act(async () => render(createElement(AiSongsPanel, { data: value, globalAiSongs: [offer], onSettings: () => {}, playlistAction: () => "" }), container));
}
function globalBox() { return [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(node => node.parentElement!.textContent === "GLOBAL に公開 (匿名)")!; }
function button(label: string) { return [...container.querySelectorAll("button")].find(node => node.textContent === label)!; }

it("defaults GLOBAL off and sends opt-in only after all disclosure text is accepted", async () => {
  await mount(); expect(globalBox().checked).toBe(false); expect(globalBox().disabled).toBe(false);
  await act(async () => globalBox().click());
  expect(sendMessage).not.toHaveBeenCalled(); expect(globalBox().checked).toBe(false);
  const disclosure = document.querySelector("dialog")!.textContent!;
  await answerDialog(false);
  expect(disclosure).toContain("曲名と音声が、匿名の不特定の相手に送られます");
  expect(disclosure).toContain("プロンプトやモデル名は送りません");
  expect(disclosure).toContain("公開をやめても回収はできません");
  expect(disclosure).toContain("あなたの GLOBAL 上の参加を見分けられる可能性");
  await act(async () => globalBox().click());
  await answerDialog(true);
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "ai-song-global-share", id: song.id, globalShare: true });
});

it("requires share consent and enforces the size cap, while allowing revocation", async () => {
  await mount(data("receive")); expect(globalBox().disabled).toBe(true);
  expect(container.textContent).toContain("GLOBAL の共有をオンにすると使えます");
  await mount(data("share", { ...song, bytes: MAX_GLOBAL_AI_SONG_BYTES })); expect(globalBox().disabled).toBe(false);
  await mount(data("share", { ...song, bytes: MAX_GLOBAL_AI_SONG_BYTES + 1 })); expect(globalBox().disabled).toBe(true);
  expect(container.textContent).toContain("12 MiB を超える曲は GLOBAL に公開できません");
  await mount(data("off", { ...song, globalShare: true }));
  expect(globalBox().disabled).toBe(false); expect(globalBox().checked).toBe(true);
  await act(async () => globalBox().click());
  expect(document.querySelector("dialog")).toBeNull();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "ai-song-global-share", id: song.id, globalShare: false });
});

it("omits GLOBAL re-sharing for received songs", async () => {
  await mount(data("share", { ...song, source: { did: "dummy", name: "友人", id: song.id } }));
  expect(globalBox()).toBeUndefined();
});

it("renders anonymous offers as text and offers only preview and session hiding", async () => {
  await act(async () => render(createElement(GlobalAiSongs, { songs: [offer] }), container));
  expect(container.textContent).toContain("近くの人の AI 曲 (試聴のみ)");
  expect(container.textContent).toContain("匿名の相手が公開した AI 曲です。内容は確認されていません。保存やライブラリへの追加はできません。");
  expect(container.querySelector("h3")!.textContent).toBe(offer.title);
  expect(container.querySelector("img")).toBeNull(); expect(container.textContent).toContain("2:05");
  expect([...container.querySelectorAll("button")].map(node => node.textContent)).toEqual(["試聴", "この曲を隠す"]);
  await act(async () => button("試聴").click());
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "global-ai-preview", peer: offer.peer, gid: offer.gid });
  await act(async () => button("この曲を隠す").click());
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "global-ai-hide", peer: offer.peer, gid: offer.gid });
});

it("does not render offers when GLOBAL receiving is off", async () => {
  await mount(data("off"));
  expect(container.querySelector(".global-ai-song")).toBeNull();
  expect(container.textContent).toContain("試聴できる曲がありません");
});

it("serializes preview requests and displays retrieval failures", async () => {
  let finish: (value: unknown) => void = () => {};
  sendMessage.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await act(async () => render(createElement(GlobalAiSongs, { songs: [offer] }), container));
  await act(async () => button("試聴").click());
  expect(button("試聴").disabled).toBe(true); expect(button("この曲を隠す").disabled).toBe(true);
  await act(async () => finish({ ok: false, error: "音声の検証に失敗しました。" }));
  expect(container.textContent).toContain("音声の検証に失敗しました。");
  expect(button("試聴").disabled).toBe(false);
});
