// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { useUndoDelete } from "../src/dashboard/undo-delete";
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

it("keeps the mini-player sizes independent of the host page root font size", () => {
  expect(overlaySource).toContain("style.replaceSync(fixedRem(`");
  expect(fixedRem("a { font-size: .875rem; gap: 1.5rem; } .remote { x: 2rem }")).toBe("a { font-size: 14px; gap: 24px; } .remote { x: 32px }");
});
