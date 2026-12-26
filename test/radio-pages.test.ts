// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalData } from "../src/shared/storage";
import messages from "../public/_locales/ja/messages.json";
import { popupFixture } from "./popup-fixture";
import { song } from "./playlist-fixtures";

const track = { id: "yt:dummyRad001", youtubeId: "dummyRad001", title: "夜の曲", artist: "ダミー歌手", tags: [] };

describe("popup", () => {
  let popup: Awaited<ReturnType<typeof popupFixture>>;
  beforeEach(async () => { popup = await popupFixture(); });
  afterEach(() => popup.cleanup());

  it("shows the playing radio where the source goes and stops it without an entry to start one", async () => {
    Object.assign(popup.data.state, { current: { track, liked: false, likedBy: 0 }, queueIndex: 0, queueLength: 3,
      radio: { seed: { kind: "taste" }, startedAt: 1 }, sourceName: "あなた向けラジオ", repeat: "all" });
    await popup.mount();
    const status = popup.container.querySelector('[role="group"][aria-label="ラジオ再生中: あなた向けラジオ"]');
    expect(status?.textContent).toContain("あなた向けラジオ");
    expect(popup.container.textContent).not.toContain("この曲のラジオ");
    expect(popup.container.querySelector('[aria-label="リピート 全体"]')?.classList.contains("radio-inactive")).toBe(true);
    await popup.click("ラジオを止める");
    expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "radio-stop" });
    expect(popup.container.querySelector(".completion-snackbar")?.textContent).toBe("ラジオを止めました。今のキューはそのまま再生できます。");
  });

  it("announces a radio end once in the snackbar", async () => {
    Object.assign(popup.data.state, { current: { track, liked: false, likedBy: 0 }, queueIndex: 0, queueLength: 1,
      radioEnded: { reason: "exhausted", at: Date.now() } });
    await popup.mount();
    const snackbar = () => popup.container.querySelector(".completion-snackbar")?.textContent;
    expect(snackbar()).toBe(messages.radioEnded.message);
    await popup.act(async () => { popup.container.querySelector<HTMLElement>(".completion-snackbar span")?.remove(); });
    await popup.notify();
    await popup.flush();
    expect(popup.container.querySelectorAll(".completion-snackbar span")).toHaveLength(0);
  });
});

describe("dashboard", () => {
  let act: typeof import("preact/test-utils")["act"];
  let render: typeof import("preact")["render"];
  let container: HTMLDivElement;
  let data: Partial<LocalData>;
  let session: Record<string, unknown>;
  let storageListeners: Set<(changes: object, area: string) => void>;
  let playerState: Record<string, unknown>;
  const send = vi.fn();
  const consent = { version: 1, decidedAt: 1, global: "share", autoImport: false, allSites: false } as const;
  const library = Array.from({ length: 6 }, (_, index) => ({ track: { ...song(index + 1), artist: `ダミー ${index}` },
    addedAt: index + 1, plays: 1, liked: true, disliked: false, skips: 0, shared: false }));

  beforeEach(async () => {
    vi.resetModules();
    ({ act } = await import("preact/test-utils"));
    ({ render } = await import("preact"));
    history.replaceState(null, "", "/dashboard.html");
    container = document.createElement("div");
    container.id = "app";
    document.body.append(container);
    data = { consent, library };
    session = {};
    storageListeners = new Set();
    playerState = { current: { track: song() }, queueLength: 1, playing: false, volume: 50, muted: false };
    send.mockReset().mockImplementation(async request => request.type === "popup-state"
      ? { ok: true, state: playerState, settings: { playbackTarget: "panel" } } : { ok: true });
    vi.stubGlobal("chrome", {
      i18n: { getMessage: (key: keyof typeof messages) => messages[key]?.message, getUILanguage: () => "ja" },
      runtime: { sendMessage: send },
      storage: {
        local: { get: async () => structuredClone(data), set: async (patch: Partial<LocalData>) => { Object.assign(data, patch); } },
        session: { get: async () => structuredClone(session), set: async (items: Record<string, unknown>) => { Object.assign(session, items); } },
        onChanged: {
          addListener: (listener: (changes: object, area: string) => void) => { storageListeners.add(listener); },
          removeListener: (listener: (changes: object, area: string) => void) => { storageListeners.delete(listener); },
        },
      },
    });
  });
  afterEach(() => {
    act(() => render(null, container));
    container.remove();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });
  async function mount() {
    await act(async () => { await import("../src/dashboard/main"); });
    await act(async () => {});
    await act(async () => {});
  }
  const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === text);
  const openTab = async (name: string) => {
    const tab = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find(node => node.textContent === name)!;
    await act(async () => { tab.click(); });
  };

  it("starts a radio for you from Home with the playback target", async () => {
    await mount();
    await act(async () => { button("あなた向けラジオ")!.click(); });
    expect(send).toHaveBeenCalledWith({ target: "background", type: "radio-start", seed: { kind: "taste" }, playbackTarget: "panel" });
    expect(container.querySelector('[role="status"].status')?.textContent).toBe("ラジオを始めました。");
  });

  it("starts track and artist radios from library rows", async () => {
    await mount();
    await openTab(messages.dashboardLibrary.message);
    const row = container.querySelector(".track-row")!;
    const radioButtons = [...row.querySelectorAll<HTMLButtonElement>(".queue-track-actions button")].map(node => node.textContent);
    expect(radioButtons).toEqual(["次に再生", "キューに追加", "この曲のラジオ", "このアーティストのラジオ"]);
    const artistButton = [...row.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === "このアーティストのラジオ")!;
    await act(async () => { artistButton.click(); });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "radio-start", seed: { kind: "artist", artist: expect.stringMatching(/^ダミー \d$/) }, playbackTarget: "panel" }));
    const trackButton = [...row.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === "この曲のラジオ")!;
    await act(async () => { trackButton.click(); });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "radio-start", seed: { kind: "track", track: expect.objectContaining({ youtubeId: expect.any(String) }) } }));
  });

  it("disables Home radio when too few tracks are known", async () => {
    data.library = library.slice(0, 2);
    await mount();
    expect(button("あなた向けラジオ")!.disabled).toBe(true);
    expect(container.textContent).toContain(messages.radioNotEnoughTracks.message);
  });

  it("disables radio entries while following a listen-together host", async () => {
    session = { listenTogether: { role: "member", status: "synced", selfDid: "did:key:a", hostDid: "did:key:b", members: [] } };
    await mount();
    expect(button("あなた向けラジオ")!.disabled).toBe(true);
    expect(container.textContent).toContain(messages.radioFollowingUnavailable.message);
    await openTab(messages.dashboardLibrary.message);
    const entry = button("この曲のラジオ")!;
    expect(entry.getAttribute("aria-disabled")).toBe("true");
    send.mockClear();
    await act(async () => { entry.click(); });
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "radio-start" }));
  });

  it("hides Home radio while the library is empty", async () => {
    data.library = [];
    await mount();
    expect(button("あなた向けラジオ")).toBeUndefined();
  });

  it.each([
    ["radioNotEnoughTracks", messages.radioNotEnoughTracks.message],
    ["listenHostOnly", messages.listenHostOnly.message],
  ])("shows a %s error from starting a radio", async (errorCode, text) => {
    await mount();
    send.mockImplementation(async request => request.type === "radio-start" ? { ok: false, errorCode, error: text }
      : request.type === "popup-state" ? { ok: true, state: playerState, settings: { playbackTarget: "panel" } } : { ok: true });
    await act(async () => { button("あなた向けラジオ")!.click(); });
    expect(container.querySelector('[role="alert"].status-error')?.textContent).toBe(text);
  });

  it("announces a radio end once in the dashboard snackbar", async () => {
    playerState = { ...playerState, radioEnded: { reason: "exhausted", at: Date.now() } };
    await mount();
    const status = () => container.querySelector('[role="status"].status')?.textContent ?? "";
    expect(status()).toBe(messages.radioEnded.message);
    expect(session.radioEndedNotified).toBe((playerState.radioEnded as { at: number }).at);
    await act(async () => { button("あなた向けラジオ")!.click(); });
    expect(status()).toBe("ラジオを始めました。");
    // The same end arrives again with reloaded player states; it is not announced again.
    const reloads = send.mock.calls.filter(([request]) => request.type === "popup-state").length;
    for (let count = 0; count < 2; count++) {
      await act(async () => { for (const listener of storageListeners) listener({ player: {} }, "local"); });
      await act(async () => {});
    }
    expect(send.mock.calls.filter(([request]) => request.type === "popup-state").length).toBeGreaterThan(reloads);
    expect(status()).toBe("ラジオを始めました。");
  });

  it("does not announce a radio end another page already announced", async () => {
    const at = Date.now();
    playerState = { ...playerState, radioEnded: { reason: "exhausted", at } };
    session = { radioEndedNotified: at };
    await mount();
    expect(container.querySelector('[role="status"].status')?.textContent ?? "").not.toBe(messages.radioEnded.message);
  });
});
