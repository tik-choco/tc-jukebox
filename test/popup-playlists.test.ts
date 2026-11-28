// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from "vitest";
import { popupFixture } from "./popup-fixture";

let popup: Awaited<ReturnType<typeof popupFixture>>;
beforeEach(async () => { popup = await popupFixture(); });
afterEach(() => { document.querySelector(".playlist-picker")?.remove(); popup.cleanup(); });

it("adds the popup current track and renders its playlist source as text", async () => {
  const track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: [] };
  popup.data.state.current = { track, liked: false, likedBy: 0 };
  popup.data.state.sourceName = "<img src=x>";
  popup.data.state.playlistSource = true;
  await popup.mount();
  expect(popup.container.querySelector(".playlist-source")?.textContent).toBe("<img src=x>");
  expect(popup.container.querySelector(".playlist-source img")).toBeNull();
  popup.sendMessage.mockResolvedValueOnce({ ok: true, playlists: [{ id: "dummy-list", name: "選ぶ", containsTrack: false }] } as never);
  await popup.click("＋ プレイリストに追加");
  const checkbox = document.querySelector<HTMLInputElement>('.playlist-picker input[type="checkbox"]')!;
  await popup.act(async () => { checkbox.click(); });
  await popup.flush();
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-add", id: "dummy-list", tracks: [track] });
  expect(popup.container.querySelector('.snackbar[role="status"]')?.textContent).toBe("プレイリストに追加しました。");
});
