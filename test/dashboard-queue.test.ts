// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDashboardQueue } from "../src/dashboard/queue-dialog";
import type { Track } from "../src/core/types";

const first: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "<b>ダミー一</b>", artist: "歌手", tags: [] };
const second: Track = { ...first, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "ダミー二" };
const sendMessage = vi.fn();
const removeListener = vi.fn();
let queue: Track[];
let notify: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
let opener: HTMLButtonElement;

beforeEach(() => {
  queue = [first, second];
  removeListener.mockReset();
  sendMessage.mockReset().mockImplementation(async message => {
    if (message.type === "queue-state") return { ok: true, queue, queueIndex: 0, revision: "revision-1" };
    if (message.type === "queue-remove") queue.splice(message.index, 1);
    return { ok: true };
  });
  vi.stubGlobal("chrome", {
    runtime: { sendMessage },
    storage: { onChanged: { addListener: (listener: typeof notify) => { notify = listener; }, removeListener } },
  });
  opener = document.createElement("button"); document.body.append(opener); opener.focus();
});
afterEach(() => {
  document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true }));
  document.body.replaceChildren(); vi.unstubAllGlobals();
});
async function settled() { for (let count = 0; count < 5; count++) await Promise.resolve(); }
function button(label: string) { return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!; }

it("opens an accessible queue, preserves external titles as text, updates and restores focus", async () => {
  openDashboardQueue(); await settled();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="再生キュー"]')!;
  expect(dialog.open).toBe(true);
  expect(dialog.querySelectorAll(".queue li")).toHaveLength(2);
  expect(dialog.querySelector("b")).toBeNull();
  expect(dialog.textContent).toContain(first.title);
  openDashboardQueue();
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  queue = [first];
  notify({ playback: {} }, "session"); await settled();
  expect(dialog.querySelectorAll(".queue li")).toHaveLength(2);
  notify({ player: {} }, "local"); await settled();
  expect(dialog.querySelectorAll(".queue li")).toHaveLength(1);
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(document.querySelector("dialog")).toBeNull();
  expect(removeListener).toHaveBeenCalledWith(notify);
  expect(document.activeElement).toBe(opener);
});

it("forwards queue selection, movement and removal to background", async () => {
  openDashboardQueue(); await settled();
  button("ダミー二 を再生").click(); await settled();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-select", index: 1, revision: "revision-1" });
  button("ダミー二 を上へ").click(); await settled();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-move", from: 1, to: 0, revision: "revision-1" });
  button("ダミー二 をキューから削除").click(); await settled();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "queue-remove", index: 1, revision: "revision-1" });
  expect(document.querySelectorAll(".queue li")).toHaveLength(1);
});

it("reports a rejected operation and keeps the queue available", async () => {
  openDashboardQueue(); await settled();
  sendMessage.mockResolvedValueOnce({ ok: false, error: "テスト拒否" });
  button("ダミー二 をキューから削除").click(); await settled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("テスト拒否");
  expect(document.querySelectorAll(".queue li")).toHaveLength(2);
});

it("fetches the latest queue after a stale operation is rejected", async () => {
  openDashboardQueue(); await settled();
  queue = [second];
  sendMessage.mockResolvedValueOnce({ ok: false, error: "キューの操作が不正です。" });
  button("ダミー二 をキューから削除").click(); await settled();
  expect(document.querySelectorAll(".queue li")).toHaveLength(1);
  expect(document.querySelector(".queue")?.textContent).toContain(second.title);
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "queue-state" });
});
