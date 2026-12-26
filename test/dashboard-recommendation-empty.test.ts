// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../src/core/constants";
import { tasteProfile } from "../src/core/features";
import { anonymousPeerName } from "../src/shared/storage";
import type { LibraryEntry } from "../src/core/types";
import type { LocalData } from "../src/shared/storage";
import { getRecommendationEmptyReason } from "../src/dashboard/recommendation-empty";
import en from "../public/_locales/en/messages.json";
import messages from "../public/_locales/ja/messages.json";
import zh from "../public/_locales/zh_CN/messages.json";
import { song } from "./playlist-fixtures";

const consent = { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false } as const;
const off = { ...consent, global: "off" } as const;
const entry = (patch: Partial<LibraryEntry> = {}): LibraryEntry => ({
  track: song(), addedAt: 1, plays: 0, liked: false, disliked: false, skips: 0, shared: false, ...patch });
const untagged = entry({ track: { ...song(), tags: [] } });
const peerId = "dummy-peer";
const peers = { [peerId]: { id: peerId, name: anonymousPeerName(peerId), profile: tasteProfile([]), tracks: [], lastSeen: 1, nearby: false } };
const recommendations = [{ track: song(2), score: 1, likedBy: 1, reasons: [] }];

describe("getRecommendationEmptyReason", () => {
  it("returns globalOff when GLOBAL is off or not chosen yet", () => {
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent: off, library: [entry({ liked: true })], recommendations: [] })).toBe("globalOff");
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], library: [entry({ liked: true })], recommendations: [] })).toBe("globalOff");
  });

  it("returns noTaste for an empty library or one with no likes and no tags", () => {
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent, library: [], recommendations: [] })).toBe("noTaste");
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent, library: [untagged], recommendations: [] })).toBe("noTaste");
  });

  it("returns noPeers when there are likes or tags and no peers are connected", () => {
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent, library: [{ ...untagged, liked: true }], recommendations: [] })).toBe("noPeers");
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent, library: [entry()], recommendations: [] })).toBe("noPeers");
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent: { ...consent, global: "share" }, library: [entry()], recommendations: [] })).toBe("noPeers");
  });

  it("returns noRecommendations when a peer is connected and the list is empty", () => {
    expect(getRecommendationEmptyReason({ onlinePeerIds: [peerId], consent, library: [entry()], recommendations: [] })).toBe("noRecommendations");
  });

  it("checks globalOff before noTaste before noPeers", () => {
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent: off, library: [], recommendations: [] })).toBe("globalOff");
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent: off, library: [], recommendations })).toBe("globalOff");
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent, library: [], recommendations: [] })).toBe("noTaste");
  });

  it("returns no reason when recommendations are available", () => {
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent, library: [], recommendations })).toBeUndefined();
    expect(getRecommendationEmptyReason({ onlinePeerIds: [], consent, library: [entry({ liked: true })], recommendations })).toBeUndefined();
  });
});

describe("Recommendations screen", () => {
  let act: typeof import("preact/test-utils")["act"];
  let render: typeof import("preact")["render"];
  let container: HTMLDivElement;
  let data: Partial<LocalData>;
  const getMessage = vi.fn<(key: keyof typeof messages) => string>();
  const getUILanguage = vi.fn<() => string>();
  const send = vi.fn();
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
    getMessage.mockReset().mockImplementation(key => messages[key]?.message ?? "");
    getUILanguage.mockReset().mockReturnValue("ja");
    vi.stubGlobal("chrome", {
      i18n: { getMessage, getUILanguage },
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

  const click = (label: string, root: ParentNode = container) => act(async () => {
    [...root.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === label)!.click();
  });
  async function open(label = messages.dashboardRecommendations.message) {
    await act(async () => { await import("../src/dashboard/main"); });
    await act(async () => {});
    await click(label, container.querySelector("nav")!);
    return container.querySelector<HTMLElement>(".recommendation-empty");
  }
  const labels = (card: Element) => [...card.querySelectorAll("button")].map(button => button.textContent);

  describe.each([
    { locale: "ja", catalog: messages, connectedCopy: "GLOBAL に接続済みです。おすすめはまだありません。" },
    { locale: "en-US", catalog: en, connectedCopy: "You’re connected to GLOBAL. No recommendations are available yet." },
    { locale: "zh_CN", catalog: zh, connectedCopy: "已连接到 GLOBAL，目前还没有推荐。" },
  ])("$locale copy", ({ locale, catalog, connectedCopy }) => {
    it.each([
      { reason: "globalOff", state: { consent: off }, message: "recsGlobalOff", actions: ["homeAddUrl", "recsOpenPrivacy"] },
      { reason: "noTaste", state: { consent }, message: "recsNoTaste", actions: ["homeAddUrl", "homeEnableAutoImport"] },
      { reason: "noPeers", state: { consent, library: [entry({ liked: true })] }, message: "recsNoPeers", actions: ["homePlayRecommendedMix"] },
    ] as const)("renders $reason with $actions", async ({ reason, state, message, actions }) => {
      // Extension messages can fall back to Japanese even when the browser UI uses another locale.
      getUILanguage.mockReturnValue(locale);
      data = { consent: state.consent, library: [...(state.library ?? [])], network: "online",
        peersProtocol: PROTOCOL_VERSION, peers, onlinePeerIds: [], recommendations: [] };
      const card = (await open(catalog.dashboardRecommendations.message))!;
      expect(card.dataset.reason).toBe(reason);
      const explanation = card.querySelector("p")?.textContent;
      expect(explanation).toBe(catalog[message].message);
      expect(explanation?.trim()).toBeTruthy();
      expect(labels(card)).toEqual(actions.map(key => catalog[key].message));
      expect(labels(card).every(label => label?.trim())).toBe(true);
      if (reason === "globalOff") {
        send.mockClear();
        await click(catalog.homeAddUrl.message, card);
        expect(container.querySelector('.add-form input[type="url"]')).toBe(document.activeElement);
        expect(send).not.toHaveBeenCalled();
        await click(catalog.dashboardRecommendations.message, container.querySelector("nav")!);
        expect(container.querySelector(".recommendation-empty")?.getAttribute("data-reason")).toBe("globalOff");
      }
    });
    it.each([
      { onlinePeerIds: [], network: "error", reason: "noPeers" },
      { onlinePeerIds: [peerId], network: "online", reason: "noRecommendations" },
    ] as const)("plays a saved song for $reason", async ({ onlinePeerIds, network, reason }) => {
      getUILanguage.mockReturnValue(locale);
      data = { consent, network, peersProtocol: PROTOCOL_VERSION, peers, onlinePeerIds: [...onlinePeerIds], library: [entry()] };
      const card = (await open(catalog.dashboardRecommendations.message))!;
      expect(card.dataset.reason).toBe(reason);
      if (network === "error") {
        await click(catalog.globalConnectionRetry.message, card);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "global-rejoin" }));
      }
      await click(catalog.recsPlaySavedSong.message, card);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "play", source: "library", trackId: song().id }));
    });

    it("explains that recommendations are unavailable and opens Library when no saved song is playable", async () => {
      getUILanguage.mockReturnValue(locale);
      const track = { ...song(), id: "metadata-only", youtubeId: undefined };
      data = { consent, network: "online", peersProtocol: PROTOCOL_VERSION, peers, onlinePeerIds: [peerId], library: [entry({ track })], recommendations: [] };
      const card = (await open(catalog.dashboardRecommendations.message))!;
      expect(card.dataset.reason).toBe("noRecommendations");
      expect(card.querySelector("p")?.textContent).toBe(connectedCopy);
      expect(card.textContent).not.toContain(catalog.recsNoPeers.message);
      expect(labels(card)).toEqual([catalog.recsOpenLibrary.message]);
      await click(catalog.recsOpenLibrary.message, card);
      expect(container.querySelector("h1")?.textContent).toBe(catalog.dashboardLibrary.message);
    });

    it.each([
      { network: "connecting", message: "globalConnectionConnecting" },
      { network: "error", message: "globalConnectionFailed" },
      { network: "online", message: "recsNoPeers" },
    ] as const)("explains $network and plays the mix from liked songs", async ({ network, message }) => {
      getUILanguage.mockReturnValue(locale);
      data = { consent, network, globalConnectingSince: Date.now(), library: [entry({ liked: true })] };
      const card = (await open(catalog.dashboardRecommendations.message))!;
      expect(card.dataset.reason).toBe("noPeers");
      expect(card.querySelector("p")?.textContent).toBe(catalog[message].message);
      expect(container.querySelectorAll(".global-connection-notice")).toHaveLength(network === "online" ? 0 : 1);
      if (network === "error") {
        expect(card.textContent).toContain(catalog.globalConnectionNetworkHint.message);
        await click(catalog.globalConnectionRetry.message, card);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "global-rejoin" }));
      }
      await click(catalog.homePlayRecommendedMix.message, card);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "play", source: "mix" }));
    });
  });

  it("explains that GLOBAL is off and opens Privacy settings", async () => {
    data = { consent: off, library: [entry({ liked: true })] };
    const card = (await open())!;
    expect(card.dataset.reason).toBe("globalOff");
    expect(card.querySelector("p")?.textContent).toBe(messages.recsGlobalOff.message);
    expect(labels(card)).toEqual([messages.homeAddUrl.message, messages.recsOpenPrivacy.message]);
    await click(messages.recsOpenPrivacy.message);
    expect(container.querySelector("#settings-tab-privacy")?.getAttribute("aria-selected")).toBe("true");
    expect(location.hash).toBe("#settings/privacy");
  });

  it.each([
    { reason: "noPeers", onlinePeerIds: [], liked: false, label: "recsPlaySavedSong", playback: { source: "library", trackId: song().id } },
    { reason: "noRecommendations", onlinePeerIds: [peerId], liked: true, label: "homePlayRecommendedMix", playback: { source: "mix" } },
  ] as const)("keeps $label available during a GLOBAL retry for $reason", async ({ reason, onlinePeerIds, liked, label, playback }) => {
    data = { consent, network: "error", peersProtocol: PROTOCOL_VERSION, peers, onlinePeerIds: [...onlinePeerIds], library: [entry({ liked })] };
    const card = (await open())!;
    expect(card.dataset.reason).toBe(reason);
    let finishRetry!: (result: { ok: boolean }) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finishRetry = resolve; }));
    const retryLabel = messages.globalConnectionRetry.message;
    const retryButton = card.querySelector<HTMLButtonElement>(".global-connection-notice button")!;
    try {
      await click(retryLabel, card);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "global-rejoin" }));
      expect(retryButton.disabled).toBe(true);
      expect(card.querySelector('[role="status"]')?.textContent).toContain(messages.globalConnectionFailed.message);
      await click(messages[label].message, card);
      expect(send.mock.calls.filter(([request]) => request.type === "play")).toEqual([
        [expect.objectContaining({ type: "play", ...playback })],
      ]);
      expect(retryButton.disabled).toBe(true);
    } finally {
      await act(async () => { finishRetry({ ok: true }); });
    }
    expect(retryButton.disabled).toBe(false);
  });

  it("points an empty library to adding songs and auto-import", async () => {
    data = { consent, peersProtocol: PROTOCOL_VERSION };
    const card = (await open())!;
    expect(card.dataset.reason).toBe("noTaste");
    expect(card.querySelector("p")?.textContent).toBe(messages.recsNoTaste.message);
    expect(labels(card)).toEqual([messages.homeAddUrl.message, messages.homeEnableAutoImport.message]);
    await click(messages.homeAddUrl.message);
    expect(document.activeElement).toBe(container.querySelector('.add-form input[type="url"]'));
  });

  it("keeps failed Library input, announces the reason, and shows a duplicate through existing filters", async () => {
    data = { consent, library: [entry(), entry({ track: song(2) })] };
    await open();
    await click("ライブラリ");
    const form = container.querySelector<HTMLFormElement>(".add-form")!;
    const input = form.querySelector<HTMLInputElement>('input[type="url"]')!;
    const alert = () => form.querySelector('[role="alert"]');
    const submit = () => act(async () => { form.requestSubmit(); });
    const edit = (value: string) => act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await submit();
    expect(alert()?.textContent).toBe(messages.libraryAdd_empty.message);
    expect(document.activeElement).toBe(input);

    edit("a song title");
    expect(alert()).toBeNull();
    await submit();
    expect(alert()?.textContent).toBe(messages.libraryAdd_invalidUrl.message);
    expect(input.value).toBe("a song title");

    const url = "https://youtu.be/dummyVid001";
    edit(url);
    const search = container.querySelector<HTMLInputElement>("#library-search")!;
    act(() => {
      search.value = "hidden by search";
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    send.mockResolvedValueOnce({ ok: false, libraryAddError: "duplicate", trackId: song().id });
    await submit();
    expect(alert()?.textContent).toBe(messages.libraryAdd_duplicate.message);
    expect(input.value).toBe(url);
    expect(document.activeElement).toBe(input);
    await click(messages.libraryAddShowExisting.message, form);
    expect([...container.querySelectorAll(".track-list h2")].map(heading => heading.textContent)).toEqual([song().title]);
  });

  it("shows no message when recommendations are listed", async () => {
    data = { consent, peersProtocol: PROTOCOL_VERSION, library: [entry({ liked: true })], recommendations };
    expect(await open()).toBeNull();
    expect(container.querySelector(".track-list")?.textContent).toContain(song(2).title);
    expect([...container.querySelectorAll(".section-toolbar button")].map(button => button.textContent)).toContain("おすすめミックスを再生");
  });
});
