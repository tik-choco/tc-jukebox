// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { SimilarTracks } from "../src/dashboard/similar-tracks";
import type { LibraryEntry, Track } from "../src/core/types";

const reference: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "基準曲", artist: "dummy artist", tags: ["rock"] };
const candidate: Track = { ...reference, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "<b>似た曲</b>", artwork: "https://dummy.example.test/art.png" };
const library: LibraryEntry[] = [{ track: candidate, liked: false, disliked: false, plays: 0, skips: 0, shared: false, addedAt: 1 }];
let container: HTMLDivElement;

afterEach(() => {
  if (container) { render(null, container); container.remove(); }
  vi.unstubAllGlobals();
});

async function mount(pending = false) {
  container = document.createElement("div"); document.body.append(container);
  const send = vi.fn().mockResolvedValue(true);
  const onClose = vi.fn();
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  await act(async () => { render(h(SimilarTracks, { reference, library, recommendations: [], pending, send, onClose }), container); });
  return { send, onClose, fetch };
}

it("opens the local similar list and forwards playback and queue operations", async () => {
  const { send, fetch, onClose } = await mount();
  const dialog = container.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain(candidate.title);
  expect(dialog.querySelector("b")).toBeNull();
  expect(dialog.querySelector("img")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  const click = async (text: string) => {
    await act(async () => { [...container.querySelectorAll("button")].find(button => button.textContent === text)!.click(); });
  };
  await click("再生");
  expect(send).toHaveBeenLastCalledWith({ type: "play", source: "library", trackId: candidate.id }, "再生を開始しました。");
  await click("次に再生");
  expect(send).toHaveBeenLastCalledWith({ type: "queue-add", tracks: [candidate], next: true }, "次に再生します。");
  await click("キューに追加");
  expect(send).toHaveBeenLastCalledWith({ type: "queue-add", tracks: [candidate] }, "キューに追加しました。");
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("disables mutation controls while pending and restores focus when dismissed", async () => {
  const opener = document.createElement("button"); document.body.append(opener); opener.focus();
  try {
    await mount(true);
    expect([...container.querySelectorAll(".actions button")].every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    await act(async () => { render(null, container); });
    expect(document.activeElement).toBe(opener);
  } finally { opener.remove(); }
});
