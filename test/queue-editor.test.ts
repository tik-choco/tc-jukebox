// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createQueueEditor } from "../src/shared/queue-editor";
import { createPlaybackModes, createSleepControl } from "../src/shared/player-controls";
import type { PlayerView } from "../src/shared/messages";

afterEach(() => { document.body.replaceChildren(); });
const state: PlayerView = { playing: false, position: 20, duration: 100, volume: 50, muted: false, queueIndex: 0, queueLength: 1, network: "offline", nearbyPeers: 0, onlinePeers: 0, needsGesture: false, overlayEnabled: true };
it("offers selection, keyboard buttons and clear through background callbacks", () => {
  const request = vi.fn();
  const editor = createQueueEditor({ request });
  document.body.append(editor.element);
  editor.update([0, 1].map(n => ({ id: `yt:dummyVid00${n}`, title: `曲${n}`, artist: "歌手", tags: [] })), 0, "revision-1");
  const click = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();
  click("曲1 を再生");
  expect(request).toHaveBeenLastCalledWith({ type: "queue-select", index: 1, revision: "revision-1" });
  click("曲1 を上へ");
  expect(request).toHaveBeenLastCalledWith({ type: "queue-move", from: 1, to: 0, revision: "revision-1" });
  click("曲0 を下へ");
  expect(request).toHaveBeenLastCalledWith({ type: "queue-move", from: 0, to: 1, revision: "revision-1" });
  click("曲0 をキューから削除");
  expect(request).toHaveBeenLastCalledWith({ type: "queue-remove", index: 0, revision: "revision-1" });
  editor.element.querySelector<HTMLButtonElement>("section > button")!.click();
  expect(request).toHaveBeenLastCalledWith({ type: "queue-clear", revision: "revision-1" });
});
it("updates accessible modes and durable timer countdown and cancellation", () => {
  const command = vi.fn();
  const modes = createPlaybackModes(command);
  modes.update({ ...state, repeat: "one", shuffled: true });
  expect(modes.element.querySelector('[aria-label="リピート 1 曲"]')?.getAttribute("aria-pressed")).toBe("true");
  modes.element.querySelector<HTMLButtonElement>('[aria-label="シャッフル"]')!.click();
  expect(command).toHaveBeenCalledWith("shuffle");
  const send = vi.fn();
  const timer = createSleepControl(send);
  timer.update({ ...state, sleepTimer: { deadline: Date.now() + 60_000 } });
  expect(timer.element.textContent).toContain("残り 1 分");
  timer.element.querySelector("button")!.click();
  expect(send).toHaveBeenCalledWith(null);
  const select = timer.element.querySelector("select")!;
  select.value = "track-end";
  select.dispatchEvent(new Event("change"));
  expect(send).toHaveBeenLastCalledWith("track-end");
  timer.destroy();
});

it("reorders by drag and keeps keyboard focus with the moved occurrence", () => {
  const request = vi.fn();
  const editor = createQueueEditor({ request });
  document.body.append(editor.element);
  const tracks = [0, 1].map(n => ({ id: `yt:dummyVid00${n}`, title: `曲${n}`, artist: "歌手", tags: [] }));
  editor.update(tracks, 0, "revision-1");
  const rows = editor.element.querySelectorAll("li");
  rows[1].dispatchEvent(new Event("dragstart", { bubbles: true }));
  rows[0].dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  expect(request).toHaveBeenLastCalledWith({ type: "queue-move", from: 1, to: 0, revision: "revision-1" });
  const up = editor.element.querySelector<HTMLButtonElement>('[aria-label="曲1 を上へ"]')!;
  up.focus();
  up.click();
  editor.update([tracks[1], tracks[0]], 1);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("曲1 を再生");
});

it("attaches the displayed revision to all actions and replaces it on refresh", () => {
  const request = vi.fn();
  const editor = createQueueEditor({ request });
  const tracks = [0, 1].map(n => ({ id: `yt:dummyVid00${n}`, title: `曲${n}`, artist: "歌手", tags: [] }));
  editor.update(tracks, 0, "old-revision");
  const oldButton = editor.element.querySelector<HTMLButtonElement>('[data-action="remove"]')!;
  editor.update(tracks, 0, "fresh-revision");
  oldButton.click();
  expect(request).toHaveBeenLastCalledWith({ type: "queue-remove", index: 0, revision: "old-revision" });
  editor.element.querySelector<HTMLButtonElement>('[data-action="select"]')!.click();
  expect(request).toHaveBeenLastCalledWith({ type: "queue-select", index: 0, revision: "fresh-revision" });
});
