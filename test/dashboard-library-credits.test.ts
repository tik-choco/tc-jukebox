// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LibraryEntry } from "../src/core/types";
import type { LocalData } from "../src/shared/storage";
import messages from "../public/_locales/ja/messages.json";
import { song } from "./playlist-fixtures";

const consent = { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false } as const;
const entry: LibraryEntry = { track: song(), addedAt: 1, plays: 0, liked: false, disliked: false, skips: 0, shared: false };
let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
let container: HTMLDivElement;
let data: Partial<LocalData>;
const send = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  history.replaceState(null, "", "/dashboard.html");
  container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  data = { consent, library: [entry] };
  send.mockReset().mockImplementation(async request => request.type === "popup-state"
    ? { ok: true, state: { queueLength: 0, playing: false, volume: 50, muted: false }, settings: { playbackTarget: "panel" } }
    : request.type === "track-credits" ? { ok: true, credits: [{ role: "composer", names: ["A"] }], complete: true } : { ok: true });
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: keyof typeof messages) => messages[key]?.message ?? "", getUILanguage: () => "ja" },
    runtime: { sendMessage: send },
    storage: { local: { get: async () => structuredClone(data) }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

const creditRequests = () => send.mock.calls.map(([request]) => request).filter(request => request.type === "track-credits");
async function openLibrary() {
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => {});
  await act(async () => {
    [...container.querySelectorAll<HTMLButtonElement>("nav button")].find(button => button.textContent === messages.dashboardLibrary.message)!.click();
  });
}
const clickEnrich = () => act(async () => {
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === messages.dashboardEnrich.message)!.click();
});

it("shows a closed credits section without sending anything", async () => {
  await openLibrary();
  expect(container.querySelector(".track-credits summary")?.textContent).toBe(messages.dashboardCredits.message);
  expect(creditRequests()).toEqual([]);
});

it("refreshes the row under the track ID reported after filling in track info", async () => {
  await openLibrary();
  send.mockImplementationOnce(async () => ({ ok: true, trackId: "yt:merged" }));
  await clickEnrich();
  await act(async () => {});
  expect(creditRequests()).toEqual([{ target: "background", type: "track-credits", trackId: "yt:merged", cachedOnly: true }]);
});

it("asks for no credits when filling in track info fails", async () => {
  await openLibrary();
  send.mockImplementationOnce(async () => ({ ok: false, error: "failed" }));
  await clickEnrich();
  await act(async () => {});
  expect(creditRequests()).toEqual([]);
});
