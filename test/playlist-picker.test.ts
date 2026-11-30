// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openPlaylistPicker } from "../src/shared/playlist-picker";
import { toListenedTrack } from "../src/background/listened";
import { validatePlaylistTrack } from "../src/background/playlist-validation";

const track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: [] };
const sendMessage = vi.fn();
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
beforeEach(() => {
  document.body.replaceChildren();
  sendMessage.mockReset().mockResolvedValue({ ok: true, playlists: [
    { id: "dummy-list", name: "<img src=x>", containsTrack: false },
    { id: "dummy-existing", name: "追加済み", containsTrack: true },
  ] });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
});
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("lists existing playlists as text and sends the selected track snapshot", async () => {
  await openPlaylistPicker(document.body, [track], { nameInAddResult: true });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-list", track });
  expect(document.querySelector("label")?.textContent).toBe("<img src=x>");
  expect(document.querySelector("label img")).toBeNull();
  const checkboxes = document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(checkboxes[1].checked).toBe(true);
  expect(checkboxes[1].disabled).toBe(true);
  expect(checkboxes[1].parentElement?.textContent).toContain("すでに入っています");
  checkboxes[0].click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add", id: "dummy-list", tracks: [track] });
  expect(document.querySelector('[role="status"]')?.textContent).toBe("✓ <img src=x> に追加しました");
  expect(document.querySelector('[role="status"] img')).toBeNull();
});

it("creates a playlist with an empty name and the current track", async () => {
  await openPlaylistPicker(document.body, [track]);
  document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-create", name: "", tracks: [track] });
  expect(document.querySelector(".playlist-picker")).toBeNull();
});

it("uses the page song identity for additions and creation", async () => {
  await openPlaylistPicker(document.body, { page: true, trackId: "sp:dummyPage" });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "playlist-list", page: true, trackId: "sp:dummyPage" });
  document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add-page", id: "dummy-list", trackId: "sp:dummyPage" });
  document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-create-page", name: "", trackId: "sp:dummyPage" });
});

it("shows rejection messages and permits retry", async () => {
  await openPlaylistPicker(document.body, [track]);
  sendMessage.mockResolvedValueOnce({ ok: false, error: "すでに入っています" });
  const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  checkbox.click();
  await flush();
  expect(document.querySelector('[role="status"]')?.textContent).toBe("すでに入っています");
  expect(checkbox.disabled).toBe(false);
  expect(checkbox.checked).toBe(false);
});

it("keeps the menu inside a closed shadow root and restores keyboard focus", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = host.attachShadow({ mode: "closed" });
  const trigger = document.createElement("button");
  root.append(trigger);
  trigger.focus();
  await openPlaylistPicker(root, [track]);
  expect(document.querySelector(".playlist-picker")).toBeNull();
  const dialog = root.querySelector<HTMLElement>('[role="dialog"]')!;
  const close = [...dialog.querySelectorAll("button")].at(-1)!;
  close.focus();
  close.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  expect(root.activeElement).toBe(dialog.querySelector("input"));
  dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(root.querySelector(".playlist-picker")).toBeNull();
  expect(root.activeElement).toBe(trigger);
});

it("sends canonical copies of enriched legacy tracks for listing, addition and creation", async () => {
  const external = { ...toListenedTrack({ title: "Dummy Track", artist: "Dummy Artist" })!, artist: "Enriched Dummy Artist" };
  const spotifyId = "dummySpotifyTrack00001";
  const spotify = { ...external, id: "ext:dummy-legacy", spotifyId, title: "Dummy Spotify Track" };
  const tracks = [external, spotify];
  const before = structuredClone(tracks);
  const canonical = [toListenedTrack(external)!, toListenedTrack(spotify)!];
  await openPlaylistPicker(document.body, tracks);
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-list", track: canonical[0] });
  document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-add", id: "dummy-list", tracks: canonical });
  document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "playlist-create", name: "", tracks: canonical });
  canonical.forEach(snapshot => expect(validatePlaylistTrack(snapshot).id).toBe(snapshot.id));
  expect(tracks).toEqual(before);
});
