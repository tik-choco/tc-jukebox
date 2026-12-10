// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act } from "preact/test-utils";
import { h, render } from "preact";
import { ListeningSummaryPanel, readListeningLogView } from "../src/dashboard/listening-summary";
import type { LibraryEntry, Track } from "../src/core/types";
import messages from "../public/_locales/ja/messages.json";
import english from "../public/_locales/en/messages.json";
import { answerDialog } from "./confirm-fixture";

const now = new Date(2026, 11, 20, 12, 0).getTime();
const startedAt = new Date(2026, 10, 15, 9, 0).getTime();
const track = (id: string, title: string, artist: string, tags: string[] = []): Track => ({ id: `yt:${id}`, youtubeId: id, title, artist, tags });
const entry = (item: Track): LibraryEntry => ({ track: item, liked: false, disliked: false, shared: false, plays: 1, skips: 0, addedAt: new Date(2026, 11, 2).getTime() });
const first = track("dummyVid001", "Dummy song one", "Dummy artist", ["rock"]);
const second = track("dummyVid002", "Dummy song two", "Other artist");

let container: HTMLDivElement;
let stored: Record<string, unknown>;
let storageChanged: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
let language = "ja";
const send = vi.fn(async () => true);
const onSettings = vi.fn();

function logWith(months: Record<string, unknown>, start = startedAt) {
  return { listeningLogMeta: { version: 1, startedAt: start, months: Object.keys(months) },
    listeningLogTracks: { "yt:dummyVid001": { title: "Dummy song one", artist: "Dummy artist", tags: ["rock"] } },
    ...Object.fromEntries(Object.entries(months).map(([month, days]) => [`listeningLog:${month}`, days])) };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  stored = {};
  language = "ja";
  send.mockClear();
  onSettings.mockClear();
  vi.stubGlobal("chrome", {
    i18n: { getUILanguage: () => language },
    storage: {
      local: { get: async (keys: string[]) => structuredClone(Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]]))) },
      onChanged: { addListener: (listener: typeof storageChanged) => { storageChanged = listener; }, removeListener: vi.fn() },
    },
  });
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
  vi.unstubAllGlobals();
});

async function mount(options: { enabled?: boolean; library?: LibraryEntry[] } = {}) {
  await act(async () => {
    render(h(ListeningSummaryPanel, { library: options.library ?? [entry(first), entry(second)], enabled: options.enabled ?? true, pending: false,
      send, onSettings, now: () => now }), container);
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const text = () => container.textContent ?? "";
const headingText = () => container.querySelector(".listening-summary-period h2")?.textContent;

it("shows the totals, top songs and artists of the current month and the privacy note", async () => {
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid001": 3, "yt:dummyVid002": 1 }, "2026-12-19": { "yt:dummyVid002": 1 } } });
  await mount();
  expect(headingText()).toBe("2026年12月");
  expect(text()).toContain(messages.summaryPrivacy.message);
  expect(text()).toContain("記録は 2026年11月15日 から");
  expect([...container.querySelectorAll(".listening-summary-stats dd")].map(node => node.textContent)).toEqual(["5", "2", "2", "2"]);
  expect([...container.querySelectorAll(".listening-summary-track h3")].map(node => node.textContent)).toEqual(["Dummy song one", "Dummy song two"]);
  expect(text()).toContain(messages.summaryTopArtists.message);
  expect(text()).toContain(messages.summaryTopTags.message);
  const play = [...container.querySelectorAll<HTMLButtonElement>(".listening-summary-track button")].find(node => node.textContent === messages.dashboardPlay.message)!;
  await act(async () => { play.click(); });
  expect(send).toHaveBeenCalledWith({ type: "play", source: "library", trackId: "yt:dummyVid001" }, messages.dashboardPlaybackStarted.message);
});

it("cannot move into the future or before the month recording started, which is marked partial", async () => {
  stored = logWith({ "2026-11": { "2026-11-20": { "yt:dummyVid001": 1 } } });
  await mount();
  expect(button(messages.summaryNext.message).disabled).toBe(true);
  expect(button(messages.summaryPrevious.message).disabled).toBe(false);
  expect(text()).toContain(messages.summaryNoPlays.message);
  await act(async () => { button(messages.summaryPrevious.message).click(); });
  expect(headingText()).toBe("2026年11月");
  expect(button(messages.summaryPrevious.message).disabled).toBe(true);
  expect(button(messages.summaryNext.message).disabled).toBe(false);
  expect(text()).toContain(messages.summaryPartialMonth.message);

  const year = [...container.querySelectorAll<HTMLButtonElement>(".segmented button")].find(node => node.textContent === messages.summaryYear.message)!;
  await act(async () => { year.click(); });
  expect(headingText()).toBe("2026年");
  expect(year.getAttribute("aria-pressed")).toBe("true");
  expect(button(messages.summaryPrevious.message).disabled).toBe(true);
  expect(button(messages.summaryNext.message).disabled).toBe(true);
  expect(text()).toContain(messages.summaryPartialYear.message);
});

it("hides the tag section when the period has no tags", async () => {
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid002": 2 } } });
  await mount();
  expect(text()).toContain(messages.summaryTopTracks.message);
  expect(text()).not.toContain(messages.summaryTopTags.message);
});

it("shows an empty state before anything is recorded", async () => {
  await mount();
  expect(text().split(messages.summaryNotStarted.message)).toHaveLength(2);
  expect(container.querySelector(".listening-summary-start")).toBeNull();
  expect(container.querySelector(".listening-summary-stats")).toBeNull();
  expect(button(messages.summaryPrevious.message).disabled).toBe(true);
  expect(button(messages.summaryNext.message).disabled).toBe(true);
});

it("tells that recording is off and links to the setting", async () => {
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid001": 1 } } });
  await mount({ enabled: false });
  expect(text()).toContain(messages.summaryOff.message);
  const open = [...container.querySelectorAll("button")].find(node => node.textContent === messages.summaryOpenSettings.message)!;
  await act(async () => { open.click(); });
  expect(onSettings).toHaveBeenCalledOnce();
  // What was recorded stays visible.
  expect(container.querySelectorAll(".listening-summary-track")).toHaveLength(1);
});

it("keeps a removed song from its snapshot without playback actions", async () => {
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid001": 1 } } });
  await mount({ library: [] });
  const row = container.querySelector(".listening-summary-track")!;
  expect(row.textContent).toContain("Dummy song one");
  expect(row.textContent).toContain(messages.summaryRemovedTrack.message);
  expect(row.querySelector("button")).toBeNull();
});

it("asks before clearing the history and reloads when only log keys change", async () => {
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid001": 1 } } });
  await mount();
  const clear = () => [...container.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === messages.summaryClear.message)!;
  await act(async () => { clear().click(); });
  await answerDialog(false);
  expect(send).not.toHaveBeenCalled();
  await act(async () => { clear().click(); });
  await answerDialog(true);
  expect(send).toHaveBeenCalledWith({ type: "listening-log-clear" }, messages.summaryCleared.message);

  stored = { listeningLogMeta: { version: 1, startedAt: now, months: [] } };
  await act(async () => { storageChanged({ settings: { newValue: {} } }, "local"); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelectorAll(".listening-summary-track")).toHaveLength(1);
  await act(async () => { storageChanged({ listeningLogMeta: { newValue: stored.listeningLogMeta } }, "local"); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelectorAll(".listening-summary-track")).toHaveLength(0);
  expect(text()).toContain("記録は 2026年12月20日 から");
});

it("drops data before the start date and outside the retention window when reading", async () => {
  const storage = { get: async (keys: string[]) => Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]])) };
  stored = {
    listeningLogMeta: { version: 1, startedAt: new Date(2024, 5, 10).getTime(), months: ["2024-06", "2025-01", "2026-12"] },
    "listeningLog:2024-06": { "2024-06-11": { "yt:dummyVid001": 1 } },
    "listeningLog:2025-01": { "2025-01-02": { "yt:dummyVid001": 1 } },
    "listeningLog:2026-12": { "2026-12-01": { "yt:dummyVid001": 1 } },
  };
  expect(Object.keys((await readListeningLogView(storage as unknown as chrome.storage.StorageArea, now)).months)).toEqual(["2025-01", "2026-12"]);
  stored.listeningLogMeta = { version: 1, startedAt: new Date(2026, 11, 5).getTime(), months: ["2026-12"] };
  expect((await readListeningLogView(storage as unknown as chrome.storage.StorageArea, now)).months).toEqual({ "2026-12": {} });
  stored = { "listeningLog:2026-12": { "2026-12-01": { "yt:dummyVid001": 1 } } };
  expect(await readListeningLogView(storage as unknown as chrome.storage.StorageArea, now)).toEqual({ tracks: {}, months: {} });
});

const kindButton = (label: string) => [...container.querySelectorAll<HTMLButtonElement>(".segmented button")].find(node => node.textContent === label)!;
const clearButton = () => [...container.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === messages.summaryClear.message)!;

it("goes from January back to the previous December and opens December when a past year switches to months", async () => {
  stored = logWith({ "2025-12": { "2025-12-31": { "yt:dummyVid001": 1 } } }, new Date(2025, 2, 1).getTime());
  await mount();
  for (let step = 0; step < 11; step++) await act(async () => { button(messages.summaryPrevious.message).click(); });
  expect(headingText()).toBe("2026年1月");
  await act(async () => { button(messages.summaryPrevious.message).click(); });
  expect(headingText()).toBe("2025年12月");
  expect(container.querySelectorAll(".listening-summary-track")).toHaveLength(1);

  await act(async () => { kindButton(messages.summaryYear.message).click(); });
  expect(headingText()).toBe("2025年");
  await act(async () => { kindButton(messages.summaryMonth.message).click(); });
  expect(headingText()).toBe("2025年12月");
  await act(async () => { kindButton(messages.summaryYear.message).click(); });
  await act(async () => { button(messages.summaryNext.message).click(); });
  await act(async () => { kindButton(messages.summaryMonth.message).click(); });
  expect(headingText()).toBe("2026年12月");
});

it("returns to the current period of the same kind after the history is cleared", async () => {
  stored = logWith({ "2025-12": { "2025-12-31": { "yt:dummyVid001": 1 } } }, new Date(2025, 2, 1).getTime());
  await mount();
  await act(async () => { button(messages.summaryPrevious.message).click(); });
  expect(headingText()).toBe("2026年11月");
  send.mockResolvedValueOnce(false);
  await act(async () => { clearButton().click(); });
  await answerDialog(true);
  expect(headingText()).toBe("2026年11月");
  await act(async () => { clearButton().click(); });
  await answerDialog(true);
  expect(headingText()).toBe("2026年12月");

  await act(async () => { kindButton(messages.summaryYear.message).click(); });
  await act(async () => { button(messages.summaryPrevious.message).click(); });
  expect(headingText()).toBe("2025年");
  await act(async () => { clearButton().click(); });
  await answerDialog(true);
  expect(headingText()).toBe("2026年");
});

it("explains the clear section and the retention window when older history was cut", async () => {
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid001": 1 } } }, new Date(2024, 5, 10).getTime());
  await mount();
  expect(text()).toContain(messages.summaryRetention.message);
  expect(container.querySelector(".listening-summary-clear h2")?.textContent).toBe(messages.summaryClearHeading.message);
  expect(text()).toContain(messages.summaryClearSectionDescription.message);
  act(() => render(null, container));
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid001": 1 } } }, new Date(2025, 0, 1).getTime());
  await mount();
  expect(text()).not.toContain(messages.summaryRetention.message);
});

it("uses the singular play count in English", async () => {
  language = "en";
  stored = logWith({ "2026-12": { "2026-12-01": { "yt:dummyVid001": 1, "yt:dummyVid002": 3 } } });
  await mount();
  const counts = [...container.querySelectorAll(".listening-summary-track .track-source")].map(node => node.textContent);
  expect(counts).toEqual([english.summaryPlayCount.message.replace("$1", "3"), english.summaryPlayCountOne.message.replace("$1", "1")]);
});
