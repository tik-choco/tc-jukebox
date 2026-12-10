// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseLrc, currentLyricIndex } from "../src/shared/lrc";
import { createLyricsView } from "../src/shared/lyrics-view";
import { createLyrics } from "../src/shared/lyrics-controller";
import type { PlayerView } from "../src/shared/messages";

vi.mock("../src/shared/lyrics-consent", () => ({ confirmLyricsUse: vi.fn(async () => true) }));
const sample = "[00:01.00]Dummy first\n[00:03.50][00:06.25]Dummy second";
const player: PlayerView = { current: { track: { id: "yt:dummy000001", title: "Dummy", artist: "Example", tags: [] }, liked: false, likedBy: 0 }, playing: true, position: 1, duration: 60, volume: 50, muted: false, queueIndex: 0, queueLength: 1, network: "offline", nearbyPeers: 0, onlinePeers: 0, needsGesture: false, overlayEnabled: true };
let changed: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
let removed: (permissions: chrome.permissions.Permissions) => void;
let enabled: boolean;
const send = vi.fn(async (request: { type: string }) => request.type === "lyrics-state"
  ? { enabled } : request.type === "lyrics-get"
    ? { status: "ready", lyrics: { syncedLyrics: sample } } : { ok: true });
beforeEach(() => {
  enabled = true;
  send.mockClear();
  vi.stubGlobal("chrome", {
    runtime: { sendMessage: send },
    storage: { onChanged: { addListener: vi.fn(fn => { changed = fn; }), removeListener: vi.fn() } },
    permissions: { onRemoved: { addListener: vi.fn(fn => { removed = fn; }), removeListener: vi.fn() } },
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.replaceChildren(); });

it("parses multiple tags, millisecond precision, offsets and stable timestamps", () => {
  const lines = parseLrc(`[offset:-500]\n${sample}\n[01:02.125]Dummy last`);
  expect(lines.map(line => line.time)).toEqual([.5, 3, 5.75, 61.625]);
  expect(lines[2].text).toBe("Dummy second");
  expect(parseLrc("[offset:500]\n[00:01]Dummy")[0].time).toBe(1.5);
});
it("skips malformed timestamps and metadata and rejects oversized lyrics", () => {
  expect(parseLrc("[ar:Example]\n[00:99]Bad\n[00:01.xx]Bad\n[0:02.20][Dummy] Good\n[00:03][00:99]Bad\nPlain"))
    .toEqual([{ time: 2.2, text: "[Dummy] Good" }]);
  expect(parseLrc("x".repeat(65_537))).toEqual([]);
  expect(parseLrc("[offset:-2000]\n[00:01]Dummy")[0].time).toBe(0);
});
it("finds the current line at boundaries, backward seeks and duplicate times", () => {
  const lines = parseLrc("[00:01]A\n[00:03]B\n[00:03]C");
  expect(currentLyricIndex(lines, 0)).toBe(-1);
  expect(currentLyricIndex(lines, 1)).toBe(0);
  expect(currentLyricIndex(lines, 3)).toBe(2);
  expect(currentLyricIndex(lines, 2)).toBe(0);
  expect(currentLyricIndex(lines, NaN)).toBe(-1);
  expect(currentLyricIndex([], 10)).toBe(-1);
});
it("renders lyric text safely, highlights the current row and seeks on click", () => {
  const seek = vi.fn();
  const view = createLyricsView(seek);
  document.body.append(view.element);
  view.show({ syncedLyrics: "[00:01]<img src=x onerror=alert(1)>\n[00:03]Dummy" });
  view.update(3);
  expect(view.element.querySelector("img")).toBeNull();
  expect(view.element.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(view.element.querySelector('[aria-current="true"]')?.textContent).toBe("Dummy");
  view.element.querySelector<HTMLButtonElement>(".lyric-line")!.click();
  expect(seek).toHaveBeenCalledWith(1);
  expect(view.element.textContent).toContain("歌詞: LRCLIB");
  view.destroy();
});
it("pauses follow after user scrolling and resumes using reduced-motion scrolling", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const view = createLyricsView(vi.fn());
  document.body.append(view.element);
  const content = view.element.querySelector<HTMLElement>(".lyrics-content")!;
  const scroll = vi.fn();
  content.scrollTo = scroll;
  view.show({ syncedLyrics: sample });
  view.update(1);
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: "instant" }));
  content.dispatchEvent(new WheelEvent("wheel"));
  scroll.mockClear();
  view.update(4);
  expect(scroll).not.toHaveBeenCalled();
  const resume = view.element.querySelector<HTMLButtonElement>(".lyrics-resume")!;
  expect(resume.hidden).toBe(false);
  resume.click();
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(resume.hidden).toBe(true);
  view.destroy();
});
it("displays unsynchronized lyrics and missing lyrics", () => {
  const view = createLyricsView(vi.fn());
  view.show({ plainLyrics: "Dummy plain\nDummy second" });
  expect(view.element.querySelector(".lyrics-plain")?.textContent).toBe("Dummy plain\nDummy second");
  expect(view.element.querySelector(".lyric-line")).toBeNull();
  view.show(undefined);
  expect(view.element.textContent).toContain("歌詞が見つかりません");
  expect(view.element.querySelector<HTMLElement>(".lyrics-attribution")!.hidden).toBe(true);
  view.destroy();
});
it("falls back to plain lyrics when timestamp expansion exceeds its limit", () => {
  const view = createLyricsView(vi.fn());
  view.show({ syncedLyrics: `${"[00:01]".repeat(17)}Dummy`, plainLyrics: "Dummy fallback" });
  expect(view.element.querySelector(".lyric-line")).toBeNull();
  expect(view.element.querySelector(".lyrics-plain")?.textContent).toBe("Dummy fallback");
  view.show({ syncedLyrics: `${"[00:01]".repeat(17)}Dummy` });
  expect(view.element.querySelector(".lyrics-plain")?.textContent).toBe("歌詞が見つかりません");
  view.destroy();
});
it("caps cached plain lyrics by both displayed characters and lines", () => {
  const view = createLyricsView(vi.fn());
  view.show({ plainLyrics: "First\r\nSecond" });
  expect(view.element.querySelector(".lyrics-plain")?.textContent).toBe("First\r\nSecond");
  view.show({ plainLyrics: "x".repeat(200_001) });
  expect(view.element.querySelector(".lyrics-plain")?.textContent).toHaveLength(200_000);
  view.show({ plainLyrics: Array.from({ length: 2_001 }, () => "Dummy").join("\n") });
  expect(view.element.querySelector(".lyrics-plain")?.textContent?.split("\n")).toHaveLength(2_000);
  view.destroy();
});
it("renders bounded synced lyrics with deduplicated tags and empty placeholders", () => {
  const view = createLyricsView(vi.fn());
  view.show({ syncedLyrics: "[00:01][00:01.0]\n[00:01]Dummy" });
  expect(view.element.querySelectorAll(".lyric-line")).toHaveLength(2);
  expect(view.element.querySelector(".lyrics-content")?.textContent).toBe("♪Dummy");
  view.destroy();
});
it("loads once per track and keeps position ticks local", async () => {
  const control = createLyrics(vi.fn());
  control.update(player);
  await vi.waitFor(() => expect(control.element.querySelectorAll(".lyric-line")).toHaveLength(3));
  control.update({ ...player, position: 4 });
  control.update({ ...player, position: 5 });
  expect(send.mock.calls.map(call => call[0].type)).toEqual(["lyrics-state", "lyrics-get", "lyrics-translation-state"]);
  expect(control.element.querySelector('[aria-current="true"]')?.textContent).toBe("Dummy second");
  control.destroy();
});
it("hides stale lyrics and stops fetching after consent or permission removal", async () => {
  const control = createLyrics(vi.fn());
  control.update(player);
  await vi.waitFor(() => expect(control.element.querySelector(".lyric-line")).toBeTruthy());
  enabled = false;
  changed({ lyricsConsent: { newValue: undefined } }, "local");
  await vi.waitFor(() => expect(control.element.querySelector<HTMLButtonElement>(".lyrics-enable")!.hidden).toBe(false));
  expect(control.element.querySelector(".lyric-line")).toBeNull();
  send.mockClear();
  removed({ origins: ["https://lrclib.net/*"] });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenCalledWith({ target: "background", type: "lyrics-state" });
  control.destroy();
});
it("avoids requests for local AI songs and preview playback", () => {
  const control = createLyrics(vi.fn());
  control.update({ ...player, current: { ...player.current!, track: { ...player.current!.track, localAudioId: "dummy" } } });
  control.update({ ...player, preview: { title: "Dummy", playing: false, position: 0, duration: 60, loading: false } });
  expect(send).not.toHaveBeenCalled();
  expect(control.element.textContent).toContain("AI 曲と試聴では歌詞を取得しません");
  control.destroy();
});
