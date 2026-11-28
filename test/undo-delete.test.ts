// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { DELETE_UNDO_MS, useUndoDelete } from "../src/dashboard/undo-delete";
import { fixedRem } from "../src/shared/fixed-rem";
import overlaySource from "../src/content/overlay.ts?raw";

let container: HTMLDivElement;
let remove: ReturnType<typeof useUndoDelete>["remove"];

function Host() {
  const deletion = useUndoDelete();
  remove = deletion.remove;
  return deletion.notice;
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  act(() => { render(h(Host, {}), container); });
});

afterEach(() => {
  act(() => { render(null, container); });
  container.remove();
  vi.useRealTimers();
});

it("saves a pending deletion when the dashboard view unmounts before the undo window ends", () => {
  const commit = vi.fn().mockResolvedValue(true);
  act(() => { remove("dummy-key", "ダミー曲", commit); });
  expect(commit).not.toHaveBeenCalled();
  act(() => { render(null, container); });
  expect(commit).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(10_000);
  expect(commit).toHaveBeenCalledTimes(1);
});

it("saves a pending deletion when the page is hidden for good", () => {
  const commit = vi.fn().mockResolvedValue(true);
  act(() => { remove("dummy-key", "ダミー曲", commit); });
  dispatchEvent(new Event("pagehide"));
  expect(commit).toHaveBeenCalledTimes(1);
});

it("does not save a deletion that was undone", () => {
  const commit = vi.fn().mockResolvedValue(true);
  act(() => { remove("dummy-key", "ダミー曲", commit); });
  const undo = [...container.querySelectorAll("button")].find(button => button.textContent === "元に戻す");
  act(() => { undo?.click(); });
  act(() => { render(null, container); });
  expect(commit).not.toHaveBeenCalled();
});

it("keeps consecutive deletions undoable in order with a full window for each visible notice", async () => {
  const firstCommit = vi.fn().mockResolvedValue(true);
  const secondCommit = vi.fn().mockResolvedValue(true);
  act(() => { remove("first", "一曲目", firstCommit); });
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_UNDO_MS - 1000); });
  act(() => { remove("second", "二曲目", secondCommit); });
  expect(container.querySelectorAll(".playlist-undo")).toHaveLength(1);
  expect(container.textContent).toContain("一曲目");
  expect(container.textContent).not.toContain("二曲目");

  act(() => { container.querySelector<HTMLButtonElement>(".playlist-undo button")!.click(); });
  expect(container.textContent).toContain("二曲目");
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_UNDO_MS - 1); });
  expect(firstCommit).not.toHaveBeenCalled();
  expect(secondCommit).not.toHaveBeenCalled();
  act(() => { container.querySelector<HTMLButtonElement>(".playlist-undo button")!.click(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_UNDO_MS); });
  expect(firstCommit).not.toHaveBeenCalled();
  expect(secondCommit).not.toHaveBeenCalled();
});

it("starts a queued deletion timer only after the previous visible deletion finishes saving", async () => {
  let finishFirst!: (saved: boolean) => void;
  const firstCommit = vi.fn(() => new Promise<boolean>(resolve => { finishFirst = resolve; }));
  const secondCommit = vi.fn().mockResolvedValue(true);
  act(() => {
    remove("first", "一曲目", firstCommit);
    remove("second", "二曲目", secondCommit);
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_UNDO_MS * 2); });
  expect(firstCommit).toHaveBeenCalledTimes(1);
  expect(secondCommit).not.toHaveBeenCalled();
  expect(container.textContent).toContain("削除を保存中…");
  expect(container.textContent).not.toContain("二曲目");

  await act(async () => { finishFirst(true); await Promise.resolve(); });
  expect(container.textContent).toContain("二曲目");
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_UNDO_MS - 1); });
  expect(secondCommit).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(secondCommit).toHaveBeenCalledTimes(1);
  expect(container.querySelector(".playlist-undo")).toBeNull();
});

it("advances the undo queue after a rejected save", async () => {
  const firstCommit = vi.fn().mockRejectedValue(new Error("save failed"));
  const secondCommit = vi.fn().mockResolvedValue(true);
  act(() => {
    remove("first", "一曲目", firstCommit);
    remove("second", "二曲目", secondCommit);
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_UNDO_MS); });
  expect(firstCommit).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("二曲目");
  expect(secondCommit).not.toHaveBeenCalled();
});

it.each(["pagehide", "unmount"])("saves every queued deletion on %s without later duplicate saves", async trigger => {
  const firstCommit = vi.fn().mockResolvedValue(true);
  const secondCommit = vi.fn().mockResolvedValue(true);
  act(() => {
    remove("first", "一曲目", firstCommit);
    remove("second", "二曲目", secondCommit);
  });
  act(() => {
    if (trigger === "pagehide") dispatchEvent(new Event("pagehide"));
    else render(null, container);
  });
  expect(firstCommit).toHaveBeenCalledTimes(1);
  expect(secondCommit).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_UNDO_MS * 3); });
  expect(firstCommit).toHaveBeenCalledTimes(1);
  expect(secondCommit).toHaveBeenCalledTimes(1);
});

it("keeps the mini-player sizes independent of the host page root font size", () => {
  expect(overlaySource).toContain("style.replaceSync(fixedRem(`");
  expect(fixedRem("a { font-size: .875rem; gap: 1.5rem; } .remote { x: 2rem }")).toBe("a { font-size: 14px; gap: 24px; } .remote { x: 32px }");
});
