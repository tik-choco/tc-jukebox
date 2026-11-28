// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { PlaylistsPanel } from "../src/dashboard/playlists";
import type { PlaylistSend } from "../src/dashboard/playlist-picker";
import type { Playlist } from "../src/shared/playlists";
import { emptyPlaylists } from "../src/shared/playlists";

let container: HTMLDivElement;
const first: Playlist = { id: "first", name: "一つ目", tracks: [], createdAt: 1, updatedAt: 2 };
const second: Playlist = { id: "second", name: "二つ目", tracks: [], createdAt: 1, updatedAt: 1 };
let restore: ReturnType<typeof vi.fn<PlaylistSend>>;
let send: PlaylistSend;

function setPending(pending: boolean) {
  act(() => {
    render(h(PlaylistsPanel, { playlists: { ...emptyPlaylists(), items: { first, second } }, pending, send }), container);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  restore = vi.fn<PlaylistSend>().mockResolvedValue(true);
  send = async (message, success, result) => {
    if (message.type === "playlist-delete") {
      result?.({ playlist: message.id === first.id ? first : second, deletedAt: 300 });
      return true;
    }
    return restore(message, success, result);
  };
  setPending(false);
});

afterEach(() => {
  act(() => { render(null, container); });
  container.remove();
  vi.useRealTimers();
});

async function click(text: string) {
  const button = [...container.querySelectorAll("button")].find(item => item.textContent === text);
  if (!button) throw new Error(`Missing button ${text}`);
  await act(async () => { button.click(); await Promise.resolve(); await Promise.resolve(); });
}

async function remove(index: number) {
  await act(async () => { container.querySelectorAll<HTMLButtonElement>(".playlist-select")[index].click(); });
  await click("プレイリストを削除");
}

it("keeps both consecutive playlist snapshots available and grants each displayed undo a full window", async () => {
  await remove(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
  await remove(1);
  expect(container.querySelector(".playlist-undo")?.textContent).toContain(first.name);
  await click("元に戻す");
  expect(restore).toHaveBeenLastCalledWith({ type: "playlist-restore", playlist: first, deletedAt: 300 }, "プレイリストを元に戻しました。", undefined);
  expect(container.querySelector(".playlist-undo")?.textContent).toContain(second.name);
  await act(async () => { await vi.advanceTimersByTimeAsync(7999); });
  await click("元に戻す");
  expect(restore).toHaveBeenLastCalledWith({ type: "playlist-restore", playlist: second, deletedAt: 300 }, "プレイリストを元に戻しました。", undefined);
  expect(container.querySelector(".playlist-undo")).toBeNull();
});

it("shows the next queued snapshot after expiry and preserves it when an earlier restore finishes late", async () => {
  await remove(0);
  await remove(1);
  let finishRestore!: (saved: boolean) => void;
  restore.mockImplementationOnce(() => new Promise(resolve => { finishRestore = resolve; }));
  await click("元に戻す");
  setPending(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(container.querySelector(".playlist-undo")?.textContent).toContain(second.name);
  expect(container.querySelector<HTMLButtonElement>(".playlist-undo button")?.disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(container.querySelector(".playlist-undo")?.textContent).toContain(second.name);
  await act(async () => { finishRestore(true); await Promise.resolve(); });
  setPending(false);
  expect(container.querySelector(".playlist-undo")?.textContent).toContain(second.name);
  await act(async () => { await vi.advanceTimersByTimeAsync(7999); });
  await click("元に戻す");
  expect(restore).toHaveBeenLastCalledWith({ type: "playlist-restore", playlist: second, deletedAt: 300 }, "プレイリストを元に戻しました。", undefined);
});

it("keeps a failed restore available for retry during its visible undo window", async () => {
  await remove(0);
  restore.mockResolvedValueOnce(false);
  await click("元に戻す");
  expect(container.querySelector(".playlist-undo")?.textContent).toContain(first.name);
  await click("元に戻す");
  expect(restore).toHaveBeenCalledTimes(2);
  expect(container.querySelector(".playlist-undo")).toBeNull();
});
