// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PanelOutbound, PlayerView } from "../src/shared/messages";

vi.mock("../src/panel/embed", () => ({ createPanelEmbed: () => ({}) }));
vi.mock("../src/panel/visibility", () => ({ guardPanelVisibility: () => ({ stop: vi.fn(), load: vi.fn(), command: vi.fn(), observe: vi.fn() }) }));
let receive: (message: PanelOutbound) => void;
const sendMessage = vi.fn();
const track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: [] };
const state: PlayerView = {
  current: { track, liked: false, likedBy: 0 }, sourceName: "<script>名前</script>", playlistSource: true,
  playing: false, volume: 80, muted: false, position: 0, duration: 0,
  queueIndex: 0, queueLength: 1, nearbyPeers: 0, onlinePeers: 0,
  network: "offline", needsGesture: false, overlayEnabled: true,
};
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
beforeEach(async () => {
  vi.resetModules();
  sendMessage.mockReset().mockResolvedValue({ ok: true, playlists: [{ id: "dummy-list", name: "選ぶ", containsTrack: false }] });
  document.body.replaceChildren();
  const app = document.createElement("main");
  app.id = "app";
  document.body.append(app);
  vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async () => ({ settings: { playbackTarget: "panel" } })) }, onChanged: { addListener: vi.fn() } }, runtime: {
    sendMessage,
    connect: () => ({ postMessage: vi.fn(), onMessage: { addListener: (listener: typeof receive) => { receive = listener; } }, onDisconnect: { addListener: vi.fn() } }),
    openOptionsPage: vi.fn(),
  } });
  await import("../src/panel/main");
  receive({ type: "state", state, queue: [track] });
});
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("adds the panel current track through the playlist checklist", async () => {
  const add = [...document.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "プレイリストに追加")!;
  add.click();
  await flush();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-list", track });
  document.querySelector<HTMLInputElement>('.playlist-picker input[type="checkbox"]')!.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add", id: "dummy-list", tracks: [track] });
  expect(document.querySelector(".snackbar[role=status]")?.textContent).toBe("プレイリストに追加しました。");
});

it("updates the playlist source even when the playback queue is unchanged", () => {
  expect(document.querySelector(".playlist-source")?.textContent).toBe("<script>名前</script>");
  expect(document.querySelector(".playlist-source script")).toBeNull();
  receive({ type: "state", state: { ...state, sourceName: "保存ミックス", playlistSource: undefined }, queue: [track] });
  expect(document.querySelector<HTMLElement>(".playlist-source")?.hidden).toBe(true);
  receive({ type: "state", state: { ...state, current: undefined }, queue: [track] });
  expect([...document.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "プレイリストに追加")?.disabled).toBe(true);
});

it("shows GLOBAL preview metadata and disables library-related controls", () => {
  receive({ type: "state", state: { ...state, current: undefined, output: "local", duration: 5,
    preview: { title: "<img src=x>", playing: false, loading: false, position: 0, duration: 5 } }, queue: [track] });
  expect(document.querySelector(".details h2")?.textContent).toBe("<img src=x>");
  expect(document.querySelector(".details img")).toBeNull();
  expect(document.querySelector(".details")?.textContent).toContain("近くの人の AI 曲 (試聴)");
  for (const text of ["前へ", "次へ", "いいね", "プレイリストに追加"]) {
    expect([...document.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === text)?.disabled).toBe(true);
  }
  expect(document.querySelector<HTMLElement>(".queue")?.hidden).toBe(true);
  expect(document.querySelector<HTMLInputElement>('input[aria-label="再生位置"]')?.disabled).toBe(false);
});


it("shows the playing radio by name and in the queue, stops it, and announces its end once", async () => {
  const radio = { seed: { kind: "artist" as const, artist: "歌手" }, startedAt: 1 };
  receive({ type: "state", state: { ...state, playlistSource: undefined, sourceName: "歌手 のラジオ", radio, repeat: "all" }, queue: [track] });
  expect(document.querySelector<HTMLElement>(".playlist-source")?.hidden).toBe(false);
  expect(document.querySelector(".playlist-source")?.textContent).toBe("歌手 のラジオ");
  const status = document.querySelector<HTMLElement>(".queue-editor .radio-status")!;
  expect(status.hidden).toBe(false);
  expect(status.getAttribute("aria-label")).toBe("ラジオ再生中: 歌手 のラジオ");
  expect(document.querySelector('[aria-label="リピート 全体"]')?.classList.contains("radio-inactive")).toBe(true);
  [...status.querySelectorAll("button")].find(button => button.textContent === "ラジオを止める")!.click();
  await flush();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "radio-stop" });
  expect(document.querySelector(".snackbar[role=status]")?.textContent).toBe("ラジオを止めました。今のキューはそのまま再生できます。");
  const radioEnded = { reason: "exhausted" as const, at: Date.now() };
  receive({ type: "state", state: { ...state, playlistSource: undefined, radioEnded }, queue: [track] });
  await flush();
  expect(status.hidden).toBe(true);
  expect(document.querySelector(".snackbar[role=status]")?.textContent).toContain("ラジオを終えました");
  document.querySelector(".snackbar[role=status]")!.replaceChildren();
  receive({ type: "state", state: { ...state, playlistSource: undefined, radioEnded, playing: true }, queue: [track] });
  await flush();
  expect(document.querySelector(".snackbar[role=status]")?.textContent).toBe("");
});

it("keeps the radio status when the queue is reloaded after a rejected operation", async () => {
  const radio = { seed: { kind: "taste" as const }, startedAt: 3 };
  receive({ type: "state", state: { ...state, playlistSource: undefined, radio, queueRevision: "stale" }, queue: [track] });
  const status = document.querySelector<HTMLElement>(".queue-editor .radio-status")!;
  expect(status.hidden).toBe(false);
  sendMessage.mockReset().mockImplementation(async (request: { type: string }) => request.type === "queue-state"
    ? { ok: true, queue: [track], queueIndex: 0, revision: "latest", radio: { seed: { kind: "artist", artist: "歌手" }, startedAt: 4 } }
    : { ok: false, errorCode: "playerQueueInvalidQueueOperation", error: "キューの操作が不正です。" });
  document.querySelector<HTMLButtonElement>('[aria-label="曲 をキューから削除"]')!.click();
  await flush(); await flush();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-state" });
  expect(status.hidden).toBe(false);
  expect(status.getAttribute("aria-label")).toBe("ラジオ再生中: 歌手 のラジオ");
});
