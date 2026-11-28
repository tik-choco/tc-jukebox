// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import type { LibraryEntry, Track } from "../src/core/types";
import { LibraryBrowser } from "../src/dashboard/library-browser";
import { DEFAULT_LIBRARY_VIEW, indexLibrary, selectLibrary } from "../src/dashboard/library-view";
import { normalizeMusicSearch } from "../src/shared/music-search";

const track = (id: string, title: string, artist: string, tags: string[]): Track => ({ id, title, artist, tags });
const entry = (track: Track, addedAt: number, patch: Partial<LibraryEntry> = {}): LibraryEntry =>
  ({ track, addedAt, liked: false, disliked: false, plays: 0, skips: 0, shared: false, ...patch });
const catalog = [
  entry(track("yt:dummy01", "ＡＭＰ ｶﾞｲﾄﾞ", "Blue 10", ["チル", "ROCK"]), 7, { liked: true, plays: 3, lastPlayedAt: 30 }),
  entry(track("sp:dummy02", "amp テスト", "Blue 2", ["ちる", "ロック"]), 10, { liked: true, plays: 11 }),
  entry(track("ai:dummy03", "Quiet", "ノイズ", ["ｶﾞｲﾄﾞ", "rock"]), 5, { disliked: true, plays: 7, lastPlayedAt: 40 }),
  entry(track("yt:dummy04", "Night", "The AMP Band", ["Chill"]), 8),
];
catalog[2].track.localAudioId = "ai:dummy03";

const ids = (view = DEFAULT_LIBRARY_VIEW) => selectLibrary(indexLibrary(catalog), view).map(item => item.track.id);
const container = document.createElement("div");

afterEach(() => {
  act(() => render(null, container));
  sessionStorage.clear();
  vi.useRealTimers();
});

it("searches title, artist and tags across width, casing and kana variants", () => {
  expect(normalizeMusicSearch("  Ａｍｐ　ｶﾞｲﾄﾞ  ")).toBe("amp がいど");
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, query: "ａＭｐ" })).toEqual(["sp:dummy02", "yt:dummy04", "yt:dummy01"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, query: "ガいド" })).toEqual(["yt:dummy01", "ai:dummy03"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, query: "ｂＬＵＥ ２" })).toEqual(["sp:dummy02"]);
});

it("sorts by each library order and leaves old entries without listening dates at the end", () => {
  expect(ids()).toEqual(["sp:dummy02", "yt:dummy04", "yt:dummy01", "ai:dummy03"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, sort: "oldest" })).toEqual(["ai:dummy03", "yt:dummy01", "yt:dummy04", "sp:dummy02"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, sort: "title" })).toEqual(["yt:dummy01", "sp:dummy02", "yt:dummy04", "ai:dummy03"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, sort: "artist" })).toEqual(["sp:dummy02", "yt:dummy01", "yt:dummy04", "ai:dummy03"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, sort: "plays" })).toEqual(["sp:dummy02", "ai:dummy03", "yt:dummy01", "yt:dummy04"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, sort: "lastPlayed" })).toEqual(["ai:dummy03", "yt:dummy01", "sp:dummy02", "yt:dummy04"]);
});

it("combines query, ratings, all selected tags and any selected origin", () => {
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, query: "ＡＭＰ", liked: true, excludeDisliked: true,
    tags: ["ちる", "rock"], origins: ["youtube", "spotify"], sort: "plays" })).toEqual(["yt:dummy01"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, origins: ["ai", "spotify"] })).toEqual(["sp:dummy02", "ai:dummy03"]);
  expect(ids({ ...DEFAULT_LIBRARY_VIEW, origins: ["ai"], excludeDisliked: true })).toEqual([]);
  const imported = entry(track("ext:dummy", "Live take", "Demo", []), 3, { source: "YouTube Music" });
  expect(selectLibrary(indexLibrary([imported]), { ...DEFAULT_LIBRARY_VIEW, origins: ["youtube"] })).toEqual([imported]);
});

it("indexes and filters 6,000 entries within a second", () => {
  const large = Array.from({ length: 6000 }, (_, id) => entry(
    track(`yt:dummy${id}`, `ＡＭＰ ${id}`, `JUKE ${id % 100}`, [id % 2 ? "ｶﾞｲﾄﾞ" : "Jazz", "Test"]),
    id, { liked: id % 3 === 0, plays: id % 15 },
  ));
  const started = performance.now();
  const index = indexLibrary(large);
  const result = selectLibrary(index, { ...DEFAULT_LIBRARY_VIEW, query: "ガイド", liked: true, origins: ["youtube"], sort: "artist" });
  expect(result).toHaveLength(1000);
  expect(performance.now() - started).toBeLessThan(1000);
});

it("debounces the visible count, saves search per session and clears all filters", () => {
  vi.useFakeTimers();
  const mount = () => act(() => render(createElement(LibraryBrowser, {
    library: catalog, renderRow: item => createElement("p", { class: "test-track", key: item.track.id }, item.track.title),
    mixAction: null, help: null,
  }), container));
  const count = () => container.querySelector('[role="status"]')?.textContent;
  mount();
  expect(count()).toBe("4 曲");
  const input = container.querySelector<HTMLInputElement>("#library-search")!;
  act(() => { input.value = "Ｎｉｇｈｔ"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  act(() => { vi.advanceTimersByTime(99); });
  expect(count()).toBe("4 曲");
  act(() => { vi.advanceTimersByTime(1); });
  expect(count()).toBe("1 曲 / 全 4 曲");
  act(() => render(null, container));
  mount();
  expect(container.querySelector<HTMLInputElement>("#library-search")?.value).toBe("Ｎｉｇｈｔ");
  expect(count()).toBe("1 曲 / 全 4 曲");
  act(() => [...container.querySelectorAll("button")].find(button => button.textContent === "絞り込みを解除")!.click());
  expect(count()).toBe("4 曲");
});

it("renders at most the first batch initially and exposes additional rows on demand", () => {
  const library = Array.from({ length: 850 }, (_, id) => entry(track(`yt:dummy${id}`, `${id}`, "Demo", []), id));
  act(() => render(createElement(LibraryBrowser, {
    library, renderRow: item => createElement("p", { class: "test-track", key: item.track.id }, item.track.title),
    mixAction: null, help: null,
  }), container));
  expect(container.querySelectorAll(".test-track")).toHaveLength(40);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("850 曲");
  expect(container.querySelector('option[value="lastPlayed"]')).toBeNull();
  act(() => container.querySelector<HTMLButtonElement>(".library-more")!.click());
  expect(container.querySelectorAll(".test-track")).toHaveLength(80);
});
