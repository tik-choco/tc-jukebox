// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalData } from "../src/shared/storage";
import type { RadioStationStore } from "../src/shared/radio-stations";
import messages from "../public/_locales/ja/messages.json";
import { song } from "./playlist-fixtures";

let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
let container: HTMLDivElement;
let data: Partial<LocalData>;
const send = vi.fn();
const consent = { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false } as const;
const library = Array.from({ length: 6 }, (_, index) => ({ track: song(index + 1),
  addedAt: index + 1, plays: 1, liked: false, disliked: false, skips: 0, shared: false }));
const stations = { prunedBefore: 0, deleted: {}, items: {
  "dummy-artist": { id: "dummy-artist", name: "いつものラジオ", seed: { kind: "artist", artist: "ダミー" }, createdAt: 2, updatedAt: 2 },
  "dummy-future": { id: "dummy-future", name: "新しい版の局", seed: { kind: "dummyFuture" }, createdAt: 1, updatedAt: 1 },
} } as unknown as RadioStationStore;
const radioState = { current: { track: song() }, queueLength: 3, playing: true, volume: 50, muted: false,
  radio: { seed: { kind: "artist", artist: "ダミー" }, startedAt: 1 }, sourceName: "ダミー のラジオ" };

beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  history.replaceState(null, "", "/dashboard.html");
  container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  send.mockReset().mockImplementation(async request => request.type === "popup-state"
    ? { ok: true, state: radioState, settings: { playbackTarget: "panel" } }
    : request.type === "queue-state" ? { ok: true, queue: [song()], queueIndex: 0, revision: "dummy" } : { ok: true, id: "dummy-artist" });
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: keyof typeof messages) => messages[key]?.message, getUILanguage: () => "ja" },
    runtime: { sendMessage: send, connect: () => ({ onMessage: { addListener: vi.fn() }, onDisconnect: { addListener: vi.fn() }, postMessage: vi.fn(), disconnect: vi.fn() }) },
    storage: { local: { get: async () => structuredClone(data), set: async (patch: Partial<LocalData>) => { Object.assign(data, patch); } },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => {});
}
const stationItems = () => [...container.querySelectorAll<HTMLElement>(".home-radio-station")];
const button = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>("button")]
  .find(item => item.getAttribute("aria-label") === label || item.textContent === label)!;

it("hides the saved station list when there are no stations", async () => {
  data = { consent, library };
  await mount();
  expect(container.querySelector(".home-radio")).not.toBeNull();
  expect(container.querySelector(".home-radio-stations")).toBeNull();
});

it("lists saved stations on Home and starts, renames and deletes them", async () => {
  data = { consent, library, radioStationsV1: stations };
  await mount();
  expect(container.querySelector(".home-radio-stations h3")?.textContent).toBe(messages.radioStationsHeading.message);
  const [artist, future] = stationItems();
  expect(artist.querySelector("strong")?.textContent).toBe("いつものラジオ");
  expect(artist.querySelector("small")?.textContent).toBe("ダミー のラジオ");
  // A station from a newer version stays listed but cannot start.
  const futureStart = button(future, "「新しい版の局」を開始");
  expect(futureStart.disabled).toBe(true);
  expect(future.querySelector(".description")?.textContent).toBe(messages.radioStationUnsupportedNote.message);

  await act(async () => { button(artist, "「いつものラジオ」を開始").click(); });
  expect(send).toHaveBeenCalledWith({ target: "background", type: "radio-station-start", id: "dummy-artist", playbackTarget: "panel" });

  await act(async () => { button(artist, "「いつものラジオ」の名前を変更").click(); });
  const input = artist.querySelector<HTMLInputElement>("input")!;
  expect(input.value).toBe("いつものラジオ");
  expect(input.maxLength).toBe(80);
  await act(async () => {
    input.value = "朝のラジオ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { artist.querySelector<HTMLFormElement>("form")!.requestSubmit(); });
  expect(send).toHaveBeenCalledWith({ target: "background", type: "radio-station-rename", id: "dummy-artist", name: "朝のラジオ" });
  await vi.waitFor(() => expect(stationItems()[0].querySelector("form")).toBeNull());

  // Deleting follows the undo window used elsewhere: the station hides first and is removed when the window ends.
  await act(async () => { button(stationItems()[0], "「いつものラジオ」を削除").click(); });
  expect(stationItems().map(item => item.querySelector("strong")?.textContent)).toEqual(["新しい版の局"]);
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "radio-station-delete" }));
  await act(async () => { button(container, messages.overlayUndo.message).click(); });
  expect(stationItems()).toHaveLength(2);
  await act(async () => { button(stationItems()[0], "「いつものラジオ」を削除").click(); });
  await act(async () => { dispatchEvent(new Event("pagehide")); });
  expect(send).toHaveBeenCalledWith({ target: "background", type: "radio-station-delete", id: "dummy-artist" });
});

it("does not start a saved station while following a listen-together host", async () => {
  const { Home } = await import("../src/dashboard/home");
  const { createElement } = await import("preact");
  const { emptyPlaylists } = await import("../src/shared/playlists");
  const startStation = vi.fn();
  await act(async () => {
    render(createElement(Home, { library, mixes: [], mixTracks: {}, playlists: emptyPlaylists(), recommendations: [], friendLibraries: {},
      pending: false, play: vi.fn(), send: vi.fn(), openLibraryAdd: vi.fn(), openPrivacy: vi.fn(),
      radio: { available: true, following: true, start: vi.fn(), stations: Object.values(stations.items), startStation } }), container);
  });
  const start = button(stationItems()[0], "「いつものラジオ」を開始");
  expect(start.disabled).toBe(true);
  expect(document.getElementById(start.getAttribute("aria-describedby")!)?.textContent).toBe(messages.radioFollowingUnavailable.message);
  // Rename and delete stay available; only starting follows the host rule.
  expect(button(stationItems()[0], "「いつものラジオ」の名前を変更").disabled).toBe(false);
});

it("saves the playing radio from Now Playing and points to an existing station", async () => {
  data = { consent, library, radioStationsV1: stations };
  await mount();
  await vi.waitFor(() => expect(container.querySelector(".player-bar-open")).not.toBeNull());
  // The compact player bar keeps only the stop button.
  await vi.waitFor(() => expect(container.querySelector(".player-bar-radio")?.textContent).toContain(messages.radioStop.message));
  expect(container.querySelector(".player-bar-radio")?.textContent).not.toContain(messages.radioStationSave.message);
  await act(async () => { container.querySelector<HTMLButtonElement>(".player-bar-open")!.click(); });
  const status = await vi.waitFor(() => {
    const element = container.querySelector<HTMLElement>(".now-playing-main .radio-status, .radio-status:not(.player-bar-radio)");
    expect(element).not.toBeNull();
    return element!;
  });
  send.mockImplementation(async request => request.type === "radio-station-save"
    ? { ok: true, id: "dummy-artist", existing: true, stationName: "いつものラジオ" }
    : request.type === "popup-state" ? { ok: true, state: radioState, settings: { playbackTarget: "panel" } }
    : request.type === "queue-state" ? { ok: true, queue: [song()], queueIndex: 0, revision: "dummy" } : { ok: true });
  await act(async () => { button(status, messages.radioStationSave.message).click(); });
  expect(send).toHaveBeenCalledWith({ target: "background", type: "radio-station-save", seed: { kind: "artist", artist: "ダミー" }, name: "ダミー のラジオ" });
  await vi.waitFor(() => expect(container.textContent).toContain("このラジオは「いつものラジオ」として保存済みです。"));
});
