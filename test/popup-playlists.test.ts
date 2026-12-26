// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from "vitest";
import { popupFixture } from "./popup-fixture";

let popup: Awaited<ReturnType<typeof popupFixture>>;
beforeEach(async () => { popup = await popupFixture(); });
afterEach(() => { document.querySelector(".playlist-picker")?.remove(); popup.cleanup(); });

const rows = () => [...popup.container.querySelectorAll<HTMLButtonElement>(".playlist-row")];

it("shows saved playlists with track counts as text and starts the selected playlist", async () => {
  popup.data.playlists = [
    { id: "favorites", name: "<img src=x>", trackCount: 12 },
    { id: "empty", name: "空のリスト", trackCount: 0 },
  ];
  popup.data.state.recommendationsEnabled = false;
  await popup.mount();
  expect(popup.container.querySelector("#playlists-heading")?.textContent).toBe("プレイリスト");
  expect(rows().map(row => row.textContent)).toEqual(["<img src=x>12 曲", "空のリスト0 曲"]);
  expect(popup.container.querySelector(".playlist-list img")).toBeNull();
  expect(rows()[0].disabled).toBe(false);
  expect(rows()[1].disabled).toBe(true);
  await popup.act(async () => { rows()[0].click(); });
  await popup.flush();
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "play", source: "playlist:favorites", playbackTarget: "panel", windowId: 2 });
  expect(popup.container.querySelector(".snackbar")?.textContent).toBe("プレイリストの再生を開始しました。");
});

it("updates playlists and uses the dashboard's current playback target", async () => {
  await popup.mount();
  expect(popup.container.textContent).toContain("ダッシュボードでプレイリストを作成できます。");
  popup.data.playlists = [{ id: "new", name: "新規", trackCount: 2 }];
  await popup.storage({ playlists: { newValue: popup.data.playlists } });
  expect(rows()[0].textContent).toBe("新規2 曲");
  popup.data.settings.playbackTarget = "panel";
  await popup.storage();
  await popup.act(async () => { rows()[0].click(); });
  await popup.flush();
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "play", source: "playlist:new", playbackTarget: "panel", windowId: 2 });
});

it("disables playlist playback while consent, preparation or another operation is pending, and hides it during preview", async () => {
  popup.data.playlists = [{ id: "favorites", name: "好きな曲", trackCount: 1 }];
  popup.data.state.consentPending = true;
  await popup.mount();
  expect(rows()[0].disabled).toBe(true);
  popup.data.state.consentPending = false;
  popup.data.state.preparing = true;
  await popup.notify();
  expect(rows()[0].disabled).toBe(true);
  popup.data.state.preparing = false;
  await popup.notify();
  expect(rows()[0].disabled).toBe(false);
  let finish!: (value: { ok: boolean; error: string }) => void;
  popup.sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await popup.act(async () => { rows()[0].click(); });
  expect(rows()[0].disabled).toBe(true);
  await popup.act(async () => { finish({ ok: false, error: "再生できませんでした。" }); });
  expect(rows()[0].disabled).toBe(false);
  expect(popup.container.querySelector(".status")?.textContent).toBe("再生できませんでした。");
  popup.data.state.preview = { title: "試聴", playing: false, loading: false, position: 0, duration: 5 };
  await popup.notify();
  expect(popup.container.querySelector("#playlists-heading")).toBeNull();
});

it("adds the popup current track and renders its playlist source as text", async () => {
  const track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: [] };
  popup.data.state.current = { track, liked: false, likedBy: 0 };
  popup.data.state.sourceName = "<img src=x>";
  popup.data.state.playlistSource = true;
  await popup.mount();
  expect(popup.container.querySelector(".playlist-source")?.textContent).toBe("<img src=x>");
  expect(popup.container.querySelector(".playlist-source img")).toBeNull();
  popup.sendMessage.mockResolvedValueOnce({ ok: true, playlists: [{ id: "dummy-list", name: "選ぶ", containsTrack: false }] } as never);
  await popup.click("プレイリストに追加");
  const checkbox = document.querySelector<HTMLInputElement>('.playlist-picker input[type="checkbox"]')!;
  await popup.act(async () => { checkbox.click(); });
  await popup.flush();
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-add", id: "dummy-list", tracks: [track] });
  expect(popup.container.querySelector('.snackbar[role="status"]')?.textContent).toBe("プレイリストに追加しました。");
});
