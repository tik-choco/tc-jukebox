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
  vi.stubGlobal("chrome", { runtime: {
    sendMessage,
    connect: () => ({ postMessage: vi.fn(), onMessage: { addListener: (listener: typeof receive) => { receive = listener; } }, onDisconnect: { addListener: vi.fn() } }),
    openOptionsPage: vi.fn(),
  } });
  await import("../src/panel/main");
  receive({ type: "state", state, queue: [track] });
});
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("adds the panel current track through the playlist checklist", async () => {
  const add = [...document.querySelectorAll("button")].find(button => button.textContent === "＋ プレイリストに追加")!;
  add.click();
  await flush();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-list", track });
  document.querySelector<HTMLInputElement>('.playlist-picker input[type="checkbox"]')!.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add", id: "dummy-list", tracks: [track] });
  expect(document.querySelector(".status")?.textContent).toBe("プレイリストに追加しました。");
});

it("updates the playlist source even when the playback queue is unchanged", () => {
  expect(document.querySelector(".playlist-source")?.textContent).toBe("<script>名前</script>");
  expect(document.querySelector(".playlist-source script")).toBeNull();
  receive({ type: "state", state: { ...state, sourceName: "保存ミックス", playlistSource: undefined }, queue: [track] });
  expect(document.querySelector<HTMLElement>(".playlist-source")?.hidden).toBe(true);
  receive({ type: "state", state: { ...state, current: undefined }, queue: [track] });
  expect([...document.querySelectorAll("button")].find(button => button.textContent === "＋ プレイリストに追加")?.disabled).toBe(true);
});
