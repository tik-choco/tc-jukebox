// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../src/core/constants";
import type { AiSong } from "../src/shared/ai-songs";
import type { LocalData } from "../src/shared/storage";
import { emptyPlaylists } from "../src/shared/playlists";
import { createMetadataDeps, enrichKeyless } from "../src/shared/metadata";
import { homeShelves } from "../src/dashboard/home-shelves";
import english from "../public/_locales/en/messages.json";
import messages from "../public/_locales/ja/messages.json";
import simplifiedChinese from "../public/_locales/zh_CN/messages.json";
import { song } from "./playlist-fixtures";

const ownId = `ai:${"a".repeat(64)}`;
const friendId = `ai:${"b".repeat(64)}`;
const ownSong: AiSong = { id: ownId, partId: `f:${ownId.slice(3)}`, title: "作った曲", prompt: "", model: "dummy",
  bytes: 2, mime: "audio/wav", createdAt: 21, updatedAt: 21, visibility: "private" };
const received: AiSong = { ...ownSong, id: friendId, partId: `f:${friendId.slice(3)}`, title: "受け取った曲", createdAt: 25, updatedAt: 25,
  source: { did: `did:key:z${"A".repeat(24)}`, name: "ダミー", id: friendId } };
const library = Array.from({ length: 12 }, (_, index) => ({ track: song(index + 1),
  addedAt: index + 1, plays: 12 - index, liked: index % 2 === 0, disliked: false, skips: 0, shared: false }));
const catalog = {
  recommendations: [],
  library, mixes: [{ id: "dummy-mix", name: "先月のミックス", createdAt: 7, members: ["self"], ai: false, trackKeys: [song().id] }],
  mixTracks: { "dummy-mix": { count: 20 as const, tracks: { [song().id]: song() } } },
  playlists: { ...emptyPlaylists(), items: { "dummy-standard": { id: "dummy-standard", name: "新しいリスト", createdAt: 18, updatedAt: 18, tracks: [song(2)] } } },
  smartPlaylistsV1: { prunedBefore: 0, deleted: {}, items: { "dummy-smart": { id: "dummy-smart", name: "条件リスト", createdAt: 25, updatedAt: 25,
    visibility: "private" as const, definition: { mode: "and" as const, sort: "plays-desc" as const, rules: [{ field: "liked" as const, value: true }], limit: 1 } } } },
  aiSongs: { items: { [ownId]: ownSong, [friendId]: received }, deleted: {} },
};

it("chooses and orders tracks, collections and composed songs for each shelf", () => {
  const shelves = new Map(homeShelves(catalog).map(shelf => [shelf.id, shelf.cards]));
  expect(shelves.get("recent")?.map(card => card.title)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(i => `曲 ${i}`));
  expect(shelves.get("frequent")?.map(card => card.title)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => `曲 ${i}`));
  expect(shelves.get("liked")?.map(card => card.title)).toEqual([11, 9, 7, 5, 3, 1].map(i => `曲 ${i}`));
  expect(shelves.get("collections")?.map(card => card.title)).toEqual(["条件リスト", "新しいリスト", "先月のミックス"]);
  expect(shelves.get("collections")?.map(card => card.tracks.map(track => track.id))).toEqual([[song().id], [song(2).id], [song().id]]);
  expect(shelves.get("ai")?.map(card => card.id)).toEqual([ownId]);
});

it("omits empty shelves and unplayed entries from the most-played shelf", () => {
  const minimal = { recommendations: [], mixes: [], mixTracks: {}, library: [], playlists: emptyPlaylists() };
  expect(homeShelves(minimal)).toEqual([]);
  expect(homeShelves({ ...minimal, library: [{ ...library[0], plays: 0, liked: false }] }).map(shelf => shelf.id)).toEqual(["recent"]);
});

it("shows up to ten recommendations in their existing order", () => {
  const recommendations = library.map(({ track }) => ({ track, score: 1, likedBy: 1, reasons: [] }));
  const findShelf = (items: LocalData["recommendations"]) =>
    homeShelves({ ...catalog, recommendations: items }).find(shelf => shelf.id === "recommendations");

  expect(findShelf([])).toBeUndefined();
  expect(findShelf(recommendations.slice(0, 1))?.cards).toHaveLength(1);
  expect(findShelf(recommendations)?.cards.map(card => card.id)).toEqual(
    recommendations.slice(0, 10).map(({ track }) => track.id),
  );
});

let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
let container: HTMLDivElement;
let data: Partial<LocalData>;
const send = vi.fn();
const addStorageListener = vi.fn<(listener: Parameters<typeof chrome.storage.onChanged.addListener>[0]) => void>();
beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  history.replaceState(null, "", "/dashboard.html");
  container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  send.mockReset().mockImplementation(async request => request.type === "popup-state"
    ? { ok: true, state: { current: { track: song() }, queueLength: 1, playing: false, volume: 50, muted: false }, settings: { playbackTarget: "panel" } }
    : { ok: true });
  addStorageListener.mockClear();
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: keyof typeof messages) => messages[key]?.message, getUILanguage: () => "ja" },
    runtime: { sendMessage: send },
    storage: { local: { get: async () => structuredClone(data), set: async (patch: Partial<LocalData>) => { Object.assign(data, patch); } }, onChanged: { addListener: addStorageListener, removeListener: vi.fn() } },
  });
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
  document.documentElement.removeAttribute("lang");
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => {});
}

it("opens onboarding on a fresh install and Home after consent is saved", async () => {
  data = {};
  await mount();
  expect(container.querySelector("h1")?.textContent).toBe("はじめに");
  await act(async () => { container.querySelector<HTMLInputElement>('input[value="off"]')!.click(); });
  await act(async () => { container.querySelector<HTMLButtonElement>('.consent-panel button[type="submit"]')!.click(); });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ target: "background", type: "consent-update", global: "off" }));
  await vi.waitFor(() => expect(container.querySelector("h1")?.textContent).toBe("ホーム"));
});

const consent = { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false } as const;

it("uses the artwork fallback for new and saved iTunes results and keeps track playback available", async () => {
  const newTrack = await enrichKeyless({ ...song(1), artist: "Artist" }, createMetadataDeps({
    fetchImpl: async url => Response.json(new URL(String(url)).hostname === "itunes.apple.com" ? {
      results: [{ trackName: song(1).title, artistName: "Artist & Friend", artworkUrl100: "https://is1-ssl.mzstatic.com/image/100x100bb.jpg" }],
    } : { artists: [] }),
  }));
  const savedTrack = { ...song(2), artwork: "https://is5-ssl.mzstatic.com/image/600x600bb.jpg" };
  const otherTrack = { ...song(3), artwork: "https://i.ytimg.com/vi/dummyVid003/hqdefault.jpg" };
  const tracks = [newTrack, savedTrack, otherTrack];
  expect(newTrack).toMatchObject({ title: song(1).title, artist: "Artist & Friend" });
  data = {
    consent, library: tracks.map((track, index) => ({ ...library[index], track })),
    playlists: { ...emptyPlaylists(), items: { sample: { id: "sample", name: "Sample", createdAt: 1, updatedAt: 1, tracks } } },
  };
  await mount();

  const expectArtwork = (element: Element, url?: string) => {
    expect(element.querySelector(".artwork img")?.getAttribute("src")).toBe(url);
    expect(!!element.querySelector(".artwork .artwork-icon")).toBe(url === undefined);
  };
  const recentCards = [...container.querySelectorAll("section[aria-labelledby='home-recent'] .home-card")];
  for (const track of tracks) {
    const card = recentCards.find(element => element.querySelector("strong")?.textContent === track.title)!;
    expectArtwork(card, track === otherTrack ? otherTrack.artwork : undefined);
  }
  expectArtwork(container.querySelector("section[aria-labelledby='home-collections'] .home-card")!, otherTrack.artwork);

  const libraryTab = [...container.querySelectorAll<HTMLButtonElement>("nav button")]
    .find(button => button.textContent === messages.dashboardLibrary.message)!;
  await act(async () => { libraryTab.click(); });
  const rows = [...container.querySelectorAll(".track-row")];
  for (const track of tracks) {
    const row = rows.find(element => element.querySelector("h2")?.textContent === track.title)!;
    expect(row.querySelector(".artist")?.textContent).toBe(track.artist);
    expectArtwork(row, track === otherTrack ? otherTrack.artwork : undefined);
    const play = row.querySelector<HTMLButtonElement>(".actions button.tonal")!;
    expect(play.textContent).toBe(messages.dashboardPlay.message);
    expect(play.disabled).toBe(false);
    await act(async () => { play.click(); });
    expect(send).toHaveBeenCalledWith({ target: "background", type: "play", source: "library", trackId: track.id, playbackTarget: "panel" });
  }
});

it("marks only newly typed library tags as listener additions", async () => {
  const track = { ...song(), tags: ["jazz", "rock"] };
  data = { consent, library: [{ ...library[0], track }] };
  await mount();
  const libraryTab = [...container.querySelectorAll<HTMLButtonElement>("nav button")]
    .find(button => button.textContent === messages.dashboardLibrary.message)!;
  await act(async () => { libraryTab.click(); });
  const input = container.querySelector<HTMLInputElement>(".tag-editor input")!;
  expect(input.value).toBe("jazz, rock");
  await act(async () => {
    input.focus();
    input.value = "Rock, Jazz, 作業用";
    input.blur();
  });
  expect(send).toHaveBeenCalledWith({
    target: "background", type: "library-update", trackId: track.id,
    patch: { tags: ["rock", "jazz", "study"], addedTags: ["study"] },
  });
});

it.each([
  { uiLanguage: "en-US", lang: "en", catalogMessages: english },
  { uiLanguage: "zh-CN", lang: "zh-CN", catalogMessages: simplifiedChinese },
])("keeps the $uiLanguage locale from onboarding through home and playback errors", async ({ uiLanguage, lang, catalogMessages }) => {
  vi.spyOn(chrome.i18n, "getUILanguage").mockReturnValue(uiLanguage);
  data = catalog;
  await mount();
  expect(container.querySelector("h1")?.textContent).toBe(catalogMessages.onboardingWelcome.message);
  expect(document.documentElement.lang).toBe(lang);
  await act(async () => { container.querySelector<HTMLInputElement>('input[value="off"]')!.click(); });
  await act(async () => { container.querySelector<HTMLButtonElement>('.consent-panel button[type="submit"]')!.click(); });

  await vi.waitFor(() => expect(container.querySelector("h1")?.textContent).toBe(catalogMessages.dashboardHome.message));
  expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe(catalogMessages.dashboardMainMenu.message);
  expect(container.querySelector('nav [aria-current="page"]')?.textContent).toBe(catalogMessages.dashboardHome.message);
  expect(container.querySelector("#home-recent")?.textContent).toBe(catalogMessages.homeRecent.message);
  const play = container.querySelector<HTMLButtonElement>(".home-play")!;
  expect(play.getAttribute("aria-label")).toBe(catalogMessages.homePlayCard.message.replace("$1", song(12).title));
  send.mockResolvedValueOnce(undefined);
  await act(async () => { play.click(); });
  await vi.waitFor(() => expect(container.querySelector('main [role="alert"]')?.textContent).toBe(catalogMessages.dashboardNoResponse.message));
});

it("adds and plays the first song directly from empty Home after onboarding", async () => {
  data = { consent };
  await mount();
  const card = container.querySelector(".home-empty")!;
  expect(card.querySelector("p")?.textContent).toBe(messages.homeLibraryEmpty.message);
  const input = card.querySelector<HTMLInputElement>('input[type="url"]')!;
  expect(input.labels?.[0].textContent).toBe(messages.dashboardTrackUrl.message);
  input.focus();
  expect(document.activeElement).toBe(input);
  const play = [...card.querySelectorAll<HTMLButtonElement>("button")]
    .find(button => button.textContent === messages.dashboardAddAndPlay.message)!;
  expect(play.disabled).toBe(true);

  const enterUrl = (value: string) => act(() => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await enterUrl("https://www.youtube.com/@artist");
  expect(card.querySelector("#library-add-error")?.textContent).toBe(messages.libraryAdd_youtubeVideo.message);
  expect(input.getAttribute("aria-describedby")).toBe("library-add-error");
  expect(send.mock.calls.filter(([request]) => request.type === "library-add" || request.type === "play")).toEqual([]);

  const youtubeId = "dQw4w9WgXcQ";
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  await enterUrl(url);
  expect(card.querySelector("#library-add-error")).toBeNull();
  play.focus();
  expect(document.activeElement).toBe(play);
  await act(async () => { play.click(); });
  expect(send.mock.calls.filter(([request]) => request.type === "library-add" || request.type === "play")).toEqual([
    [expect.objectContaining({ type: "library-add", url })],
    [expect.objectContaining({ type: "play", source: "library", trackId: `yt:${youtubeId}` })],
  ]);
  expect(container.querySelector(".home-shelf")).toBeNull();

  data.library = [{ ...library[0], plays: 0, liked: false }];
  await act(async () => {
    for (const [listener] of addStorageListener.mock.calls) listener({}, "local");
  });
  await vi.waitFor(() => expect(container.querySelector(".home-shelves")).not.toBeNull());
  expect(container.querySelector(".home-shelf strong")?.textContent).toBe(song().title);
  expect(container.querySelector(".home-empty")).toBeNull();
});

it.each([
  { language: "ja", uiLanguage: "ja", catalogMessages: messages },
  { language: "en", uiLanguage: "en-US", catalogMessages: english },
  { language: "zh_CN", uiLanguage: "zh-CN", catalogMessages: simplifiedChinese },
])("offers to turn on auto-import from the empty library card in $language", async ({ uiLanguage, catalogMessages }) => {
  vi.spyOn(chrome.i18n, "getUILanguage").mockReturnValue(uiLanguage);
  data = { consent: { ...consent, global: "receive" } };
  await mount();
  const card = container.querySelector(".home-empty")!;
  const button = [...card.querySelectorAll<HTMLButtonElement>("button")]
    .find(node => node.textContent === catalogMessages.homeTurnOnAutoImport.message)!;
  const description = card.querySelector(`#${button.getAttribute("aria-describedby")}`);
  expect(description?.textContent).toBe(catalogMessages.homeAutoImportDescription.message);

  await act(async () => { button.click(); });
  expect(send).toHaveBeenCalledWith({ target: "background", type: "consent-update", global: "receive", autoImport: true, allSites: false });
  await vi.waitFor(() => expect(container.querySelector('main [role="status"]')?.textContent).toBe(catalogMessages.homeAutoImportEnabled.message));
  expect(location.hash).not.toBe("#settings/privacy");

  data = { consent: { ...consent, global: "receive", autoImport: true } };
  await act(async () => {
    for (const [listener] of addStorageListener.mock.calls) listener({}, "local");
  });
  await vi.waitFor(() => expect(container.querySelector(".home-empty")?.textContent).not.toContain(catalogMessages.homeTurnOnAutoImport.message));
  expect(container.querySelector(".home-empty")?.textContent).not.toContain(catalogMessages.homeAutoImportDescription.message);
});

it("plays a recommendation from Home with one click", async () => {
  data = {
    consent: { ...consent, global: "receive", autoImport: true },
    peersProtocol: PROTOCOL_VERSION,
    recommendations: [{ track: song(), score: 1, likedBy: 1, reasons: [] }],
  };
  await mount();
  expect(container.querySelector("#home-recommendations")?.textContent).toBe(messages.homeRecommendedForYou.message);
  await act(async () => {
    container.querySelector<HTMLButtonElement>('section[aria-labelledby="home-recommendations"] .home-play')!.click();
  });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "play", source: "recommendations", trackId: song().id }));
});

it("shows the returning listener's count and saves the current Home visit", async () => {
  data = {
    consent: { ...consent, global: "receive" },
    peersProtocol: PROTOCOL_VERSION,
    homeVisit: { lastSeenAt: 1, seenRecommendationIds: [song(1).id], friendTrackIds: [] },
    recommendations: [1, 2].map(id => ({ track: song(id), score: 1, likedBy: 1, reasons: [] })),
  };
  await mount();
  expect(container.querySelector("main")?.textContent).toContain(messages.homeNewSinceLastVisit.message.replace("$1", "1"));
  expect(data.homeVisit?.lastSeenAt).toBeGreaterThan(1);
  expect(data.homeVisit?.seenRecommendationIds).toEqual([song(1).id, song(2).id]);

  await act(async () => {
    for (const [listener] of addStorageListener.mock.calls) listener({}, "local");
  });
  expect(container.querySelector("main")?.textContent).toContain(messages.homeNewSinceLastVisit.message.replace("$1", "1"));
});

it("hides stored recommendations on Home while GLOBAL is off", async () => {
  data = { ...catalog, consent, recommendations: [{ track: song(), score: 1, likedBy: 1, reasons: [] }] };
  await mount();
  expect(container.querySelector("#home-recent")).not.toBeNull();
  expect(container.querySelector("#home-recommendations")).toBeNull();
});

it("opens Privacy from the empty card", async () => {
  data = { consent: { ...consent, autoImport: true } };
  await mount();
  const click = (label: string) => act(async () => {
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === label)!.click();
  });

  await click(messages.homeEnableAutoImport.message);
  expect(container.querySelector('#settings-tab-privacy')?.getAttribute("aria-selected")).toBe("true");
  expect(location.hash).toBe("#settings/privacy");
});

it("opens Home after consent and routes track, AI and collection actions through the existing player", async () => {
  data = { ...catalog, consent: { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false } };
  await mount();
  expect(container.querySelector("h1")?.textContent).toBe("ホーム");
  const click = (selector: string) => act(async () => { container.querySelector<HTMLButtonElement>(selector)!.click(); });
  await click('[aria-label="曲 12 を再生"]');
  expect(send).toHaveBeenCalledWith({ target: "background", type: "play", source: "library", trackId: song(12).id, playbackTarget: "panel" });
  await click('[aria-label="作った曲 を再生"]');
  expect(send).toHaveBeenCalledWith({ target: "background", type: "ai-song-play", id: ownId });
  await click('[aria-label="条件リスト を再生"]');
  expect(send).toHaveBeenCalledWith({ target: "background", type: "play", source: "smart-playlist:dummy-smart", playbackTarget: "panel" });
  await click('[aria-label="新しいリスト のキュー操作"] button:first-child');
  expect(send).toHaveBeenCalledWith({ target: "background", type: "queue-add", next: true, tracks: [song(2)] });
  await click('[aria-label="先月のミックス のキュー操作"] button:last-child');
  expect(send).toHaveBeenCalledWith({ target: "background", type: "queue-add", tracks: [song()] });
  await click('[aria-label="再生中の曲に似た曲"]');
  expect(container.querySelector("dialog.similar-tracks")?.textContent).toContain("曲 1 に似た曲");
  await click("dialog.similar-tracks .section-toolbar button");
  await act(async () => { [...container.querySelectorAll<HTMLButtonElement>("nav button")].find(button => button.textContent === "ライブラリ")!.click(); });
  const librarySimilar = [...container.querySelectorAll<HTMLButtonElement>(".track-row button")].find(button => button.textContent === "似た曲")!;
  await act(async () => { librarySimilar.click(); });
  expect(container.querySelector("dialog.similar-tracks")?.textContent).toContain("曲 12 に似た曲");
});
