// @vitest-environment happy-dom
import { answerDialog } from "./confirm-fixture";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { PlaylistsPanel } from "../src/dashboard/playlists";
import type { PlaylistSend } from "../src/dashboard/playlist-picker";
import type { TextPlaylistData } from "../src/dashboard/text-playlist";
import { aiTarget } from "../src/shared/ai-consent";
import { migrateAiSettings, resolveAiTarget } from "../src/shared/ai-config";
import { aiSongTrack } from "../src/shared/ai-songs";
import type { AiSong } from "../src/shared/ai-songs";
import { emptyPlaylists } from "../src/shared/playlists";
import { defaultSettings } from "../src/shared/storage";
import type { LibraryEntry } from "../src/core/types";

let container: HTMLDivElement;
const sendMessage = vi.fn();
const storageSet = vi.fn(async () => {});
const portDisconnect = vi.fn();
const connect = vi.fn((_options: { name: string }) => ({ disconnect: portDisconnect }));
const onSettings = vi.fn();
const send = vi.fn<PlaylistSend>();
const FRIEND_AI = `ai:${"b".repeat(64)}`;
const friendSong: AiSong = { id: FRIEND_AI, title: "Friend AI", prompt: "", model: "dummy", mime: "audio/mpeg", bytes: 1, partId: `f:${"b".repeat(64)}`,
  createdAt: 1, updatedAt: 1, visibility: "private", source: { did: `did:key:z6Mk${"1".repeat(40)}`, name: "Dummy Friend", id: FRIEND_AI } };

const entry = (index: number, extra: Partial<LibraryEntry> = {}): LibraryEntry => ({
  track: { id: `yt:dummyVid${String(index).padStart(3, "0")}`, youtubeId: `dummyVid${String(index).padStart(3, "0")}`, title: `Song ${index}`, artist: `Artist ${index}`, tags: ["jazz"] },
  liked: false, disliked: false, plays: 0, skips: 0, addedAt: index, shared: true, ...extra,
});

function data(options: { mode?: "http" | "room" | "none"; consent?: boolean; library?: LibraryEntry[] } = {}): TextPlaylistData {
  const ai = migrateAiSettings(options.mode === "room"
    ? { mode: "room", roomId: "dummy-ai-room", model: "dummy-model" }
    : { mode: options.mode ?? "http", baseUrl: "http://127.0.0.1:6478/v1", model: "dummy-model" });
  const settings = { ...defaultSettings, ai };
  const target = resolveAiTarget(settings, "playlist");
  return {
    settings, consent: { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    library: options.library ?? [entry(1), entry(2), entry(3, { disliked: true }), entry(4, { friendHidden: true }), { ...entry(5), track: aiSongTrack(friendSong) }],
    aiSongs: { items: { [FRIEND_AI]: friendSong }, deleted: {} },
    ...(options.consent === false || !target ? {} : { aiConsent: { at: 1, target: aiTarget(target) } }),
  } as TextPlaylistData;
}

const proposal = { ok: true, requestId: "x", title: "Night drive", description: "Quiet songs", tracks: [entry(2).track, entry(1).track] };
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  sendMessage.mockReset().mockImplementation(async (message: { type: string; requestId?: string }) => {
    if (message.type === "text-playlist-generate") return { ...proposal, requestId: message.requestId };
    if (message.type === "text-playlist-save") return { ok: true, id: "dummy-playlist", dropped: 0 };
    if (message.type === "settings-update") return { ok: true, aiRevision: "dummy-new-revision" };
    return { ok: true };
  });
  storageSet.mockClear(); portDisconnect.mockClear(); connect.mockClear(); onSettings.mockReset(); send.mockReset().mockResolvedValue(true);
  vi.stubGlobal("chrome", { runtime: { sendMessage, connect, id: "test" }, storage: { local: { get: vi.fn(async () => ({})), set: storageSet } },
    permissions: { request: vi.fn(async () => true), contains: vi.fn(async () => true) } });
});
afterEach(() => { render(null, container); container.remove(); document.querySelectorAll("dialog").forEach(dialog => dialog.remove()); vi.unstubAllGlobals(); });

async function mount(value = data()) {
  await act(async () => render(h(PlaylistsPanel, { playlists: emptyPlaylists(), library: value.library, pending: false, send,
    textPlaylist: { data: value, onSettings } }), container));
}
const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text)!;
async function click(text: string) { await act(async () => { button(text).click(); await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function type(value: string) {
  await act(async () => {
    const textarea = container.querySelector<HTMLTextAreaElement>(".text-playlist textarea")!;
    textarea.value = value; textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submitInput() {
  await act(async () => {
    container.querySelector(".text-playlist form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
const sent = (type: string) => sendMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
const dialogText = () => document.querySelector("dialog")?.textContent ?? "";

it("shows the entry near the mood presets and explains why it cannot open", async () => {
  await mount(data({ library: [] }));
  expect(container.querySelector(".text-playlist-entry h2")!.textContent).toBe("文章から作る");
  expect(container.querySelector(".text-playlist-entry + .mood-presets")).not.toBeNull();
  expect(button("文章から作る").disabled).toBe(true);
  expect(container.textContent).toContain("ライブラリに曲がないため作れません。");
  await mount(data({ library: [entry(1, { disliked: true })] }));
  expect(button("文章から作る").disabled).toBe(true);
  expect(container.textContent).toContain("AI に送れる曲がないため作れません");
});

it("guides to AI settings when AI is not configured", async () => {
  await mount(data({ mode: "none" }));
  await click("文章から作る");
  expect(container.textContent).toContain("AI の接続先が設定されていません。");
  expect(container.querySelector(".text-playlist textarea")).toBeNull();
  await click("AI の設定を開く");
  expect(onSettings).toHaveBeenCalledOnce();
  expect(sendMessage).not.toHaveBeenCalled();
});

it("asks for destination consent first, then shows the review screen before sending", async () => {
  await mount(data({ consent: false }));
  await click("文章から作る");
  expect(container.textContent).toContain("書いた文章はそのまま AI に送られます。");
  await type("rainy evening");
  await submitInput();
  expect(dialogText()).toContain("AI への送信を有効にしますか");
  expect(dialogText()).toContain("プレイリスト作成では入力した文章");
  await answerDialog(true);
  expect(sent("settings-update")).toEqual([expect.objectContaining({ aiApprovals: [aiTarget(resolveAiTarget(data().settings, "playlist")!)] })]);
  await vi.waitFor(() => expect(dialogText()).toContain("AI に送ってプレイリストの案を作りますか"));
  await answerDialog(true);
  await vi.waitFor(() => expect(sent("text-playlist-generate")).toHaveLength(1));
  expect(sent("text-playlist-generate")[0]).toMatchObject({ aiRevision: "dummy-new-revision", input: "rainy evening", count: 20 });
});

it("does not send when the destination consent is declined", async () => {
  await mount(data({ consent: false }));
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  await answerDialog(false);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(document.querySelector("dialog")).toBeNull();
});

it("shows what is sent, what is not and what was left out, and sends nothing on cancel", async () => {
  await mount(data({ mode: "room" }));
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  const text = dialogText();
  expect(text).toContain("AI Network ルーム");
  expect(text).toContain("dummy-ai-room");
  expect(text).toContain("rainy evening");
  expect(text).toContain("ライブラリ 5 曲のうち 2 曲の曲名・アーティスト・タグ");
  expect(text).toContain("再生回数・いいね・再生日時・追加日時、DID・表示名、URL・動画 ID");
  expect(text).toContain("好みでない曲: 1 曲");
  expect(text).toContain("AI ルームに送るため、フレンドにも見せない曲: 1 曲");
  expect(text).toContain("フレンドから受け取った AI 曲: 1 曲");
  await answerDialog(false);
  expect(sendMessage).not.toHaveBeenCalled();
});

it("sends once even when review is pressed twice, and can cancel", async () => {
  let resolve!: (value: unknown) => void;
  sendMessage.mockImplementation(async (message: { type: string }) => message.type === "text-playlist-generate"
    ? new Promise(done => { resolve = done; }) : { ok: true });
  await mount();
  await click("文章から作る");
  await type("rainy evening");
  await act(async () => {
    const form = container.querySelector(".text-playlist form")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise(done => setTimeout(done, 0));
  });
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  await answerDialog(true);
  expect(sent("text-playlist-generate")).toHaveLength(1);
  expect(container.textContent).toContain("AI がプレイリストの案を作っています");
  expect(button("送る内容を確認").disabled).toBe(true);
  await click("キャンセル");
  expect(sent("text-playlist-cancel")).toEqual([expect.objectContaining({ requestId: sent("text-playlist-generate")[0].requestId })]);
  expect(container.textContent).toContain("作成をキャンセルしました。");
  await act(async () => { resolve({ ...proposal }); await new Promise(done => setTimeout(done, 0)); });
  expect(container.querySelector(".text-playlist-proposal")).toBeNull();
});

it.each([
  ["errTextPlaylistTimedOut", "AI の応答が時間内に届きませんでした。"],
  ["errTextPlaylistResponseTooLong", "AI の応答が長すぎるため読み取れませんでした。"],
  ["errTextPlaylistResponseInvalid", "AI の応答からプレイリストの案を作れませんでした。"],
])("shows the failure %s and keeps the input", async (code, message) => {
  sendMessage.mockImplementation(async (request: { type: string }) => request.type === "text-playlist-generate"
    ? { ok: false, errorCode: code, error: message } : { ok: true });
  await mount();
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  await answerDialog(true);
  await vi.waitFor(() => expect(container.querySelector(".text-playlist .status-error")?.textContent).toContain(message));
  expect(container.querySelector<HTMLTextAreaElement>(".text-playlist textarea")!.value).toBe("rainy evening");
});

it("edits the proposal, goes back to the review screen to remake, and saves the edited result", async () => {
  await mount();
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  await answerDialog(true);
  await vi.waitFor(() => expect(container.querySelector(".text-playlist-proposal")).not.toBeNull());
  const name = container.querySelector<HTMLInputElement>(".text-playlist-proposal input")!;
  expect(name.value).toBe("Night drive");
  const titles = () => [...container.querySelectorAll(".text-playlist-proposal .playlist-track-title")].map(node => node.firstChild!.textContent);
  expect(titles()).toEqual(["Song 2", "Song 1"]);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Song 1 を上へ"]')!.click());
  expect(titles()).toEqual(["Song 1", "Song 2"]);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Song 2 を案から外す"]')!.click());
  expect(titles()).toEqual(["Song 1"]);
  await act(async () => { name.value = ""; name.dispatchEvent(new Event("input", { bubbles: true })); });

  await click("作り直す");
  expect(dialogText()).toContain("AI に送ってプレイリストの案を作りますか");
  expect(dialogText()).toContain("rainy evening");
  await answerDialog(false);
  expect(sent("text-playlist-generate")).toHaveLength(1);
  expect(titles()).toEqual(["Song 1"]);

  await click("プレイリストとして保存");
  expect(sent("text-playlist-save")).toEqual([expect.objectContaining({ name: "文章から作ったプレイリスト", description: "Quiet songs", tracks: [entry(1).track] })]);
  await vi.waitFor(() => expect(container.querySelector(".text-playlist-proposal")).toBeNull());
  expect(container.textContent).toContain("プレイリストを保存しました。");
});

it("cannot save an empty proposal", async () => {
  await mount();
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  await answerDialog(true);
  await vi.waitFor(() => expect(container.querySelector(".text-playlist-proposal")).not.toBeNull());
  for (const title of ["Song 2", "Song 1"]) await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${title} を案から外す"]`)!.click());
  expect(button("プレイリストとして保存").disabled).toBe(true);
  expect(container.textContent).toContain("曲が 1 曲もないため保存できません。");
});

it("counts the request in code points and never writes it to storage", async () => {
  await mount();
  await click("文章から作る");
  await type("🎵".repeat(600));
  const textarea = container.querySelector<HTMLTextAreaElement>(".text-playlist textarea")!;
  expect(Array.from(textarea.value)).toHaveLength(500);
  expect(container.textContent).toContain("500 / 500 文字");
  await submitInput();
  await answerDialog(true);
  await vi.waitFor(() => expect(sent("text-playlist-generate")).toHaveLength(1));
  expect(storageSet).not.toHaveBeenCalled();
  expect(sendMessage.mock.calls.filter(([message]) => message.type !== "text-playlist-generate")
    .some(([message]) => JSON.stringify(message).includes("🎵"))).toBe(false);
});

async function openProposal() {
  await mount();
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  await answerDialog(true);
  await vi.waitFor(() => expect(container.querySelector(".text-playlist-proposal")).not.toBeNull());
}

it("holds a port while sending and cancels when the page goes away", async () => {
  sendMessage.mockImplementation(async (message: { type: string }) => message.type === "text-playlist-generate" ? new Promise(() => {}) : { ok: true });
  await mount();
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  await answerDialog(true);
  const requestId = sent("text-playlist-generate")[0].requestId;
  expect(connect).toHaveBeenCalledWith({ name: `text-playlist:${requestId}` });
  expect(portDisconnect).not.toHaveBeenCalled();
  await act(async () => render(null, container));
  expect(portDisconnect).toHaveBeenCalledOnce();
  expect(sent("text-playlist-cancel")).toEqual([expect.objectContaining({ requestId })]);
});

it("releases the port when the proposal arrives", async () => {
  await openProposal();
  expect(connect).toHaveBeenCalledOnce();
  expect(portDisconnect).toHaveBeenCalledOnce();
});

it("replaces the proposal with a new one when remade, and focuses its heading", async () => {
  await openProposal();
  const heading = container.querySelector(".text-playlist-proposal h2")!;
  expect(document.activeElement).toBe(heading);
  expect(heading.getAttribute("tabindex")).toBe("-1");
  sendMessage.mockImplementation(async (message: { type: string; requestId?: string }) => message.type === "text-playlist-generate"
    ? { ok: true, requestId: message.requestId, title: "Second try", description: "Another order", tracks: [entry(1).track] } : { ok: true });
  await act(async () => (document.activeElement as HTMLElement).blur());
  await click("作り直す");
  await answerDialog(true);
  await vi.waitFor(() => expect(container.querySelector<HTMLInputElement>(".text-playlist-proposal input")!.value).toBe("Second try"));
  expect(sent("text-playlist-generate")).toHaveLength(2);
  expect(sent("text-playlist-generate")[1].input).toBe("rainy evening");
  expect(container.querySelector<HTMLTextAreaElement>(".text-playlist-proposal textarea")!.value).toBe("Another order");
  expect([...container.querySelectorAll(".text-playlist-proposal .playlist-track-title")].map(node => node.firstChild!.textContent)).toEqual(["Song 1"]);
  expect(container.textContent).toContain("1 曲");
  expect(document.activeElement).toBe(container.querySelector(".text-playlist-proposal h2"));
});

it("keeps focus on the moved track", async () => {
  await openProposal();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Song 2 を下へ"]')!.click());
  // Song 2 is now last, so its down button is disabled and focus goes to its up button.
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Song 2 を上へ");
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Song 2 を上へ"]')!.click());
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Song 2 を下へ");
});

it("links to AI settings when host access is missing", async () => {
  sendMessage.mockImplementation(async (message: { type: string }) => message.type === "text-playlist-generate"
    ? { ok: false, errorCode: "errAiHostPermissionRequired", error: "dummy host permission error" } : { ok: true });
  await mount();
  await click("文章から作る");
  await type("rainy evening");
  await submitInput();
  await answerDialog(true);
  await vi.waitFor(() => expect(container.querySelector(".text-playlist .status-error")).not.toBeNull());
  await click("AI の設定を開く");
  expect(onSettings).toHaveBeenCalledOnce();
});
