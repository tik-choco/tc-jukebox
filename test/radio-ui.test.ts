// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../src/core/types";
import type { PlayerView } from "../src/shared/messages";
import { QueueTrackActions } from "../src/dashboard/queue-track-actions";
import { Home } from "../src/dashboard/home";
import { NowPlaying } from "../src/dashboard/now-playing";
import { PlayerBar } from "../src/dashboard/player-bar";
import { openDashboardQueue } from "../src/dashboard/queue-dialog";
import { createQueueEditor } from "../src/shared/queue-editor";
import { createPlaybackModes } from "../src/shared/player-controls";
import { artistRadioAvailable, createRadioEndedNotice, listenFollowing, radioCandidateSources, radioName, RADIO_ENDED_NOTICE_MS, RADIO_ENDED_NOTIFIED_KEY } from "../src/shared/radio";
import { RADIO_MAX_ARTIST_LENGTH } from "../src/core/radio";
import { createPlayerView } from "../src/background/player";
import { defaultSettings } from "../src/shared/storage";
import { emptyPlaylists } from "../src/shared/playlists";
import { song } from "./playlist-fixtures";

const track: Track = { id: "yt:dummyRad001", youtubeId: "dummyRad001", title: "夜の曲", artist: "ダミー歌手", tags: ["chill"] };
const next: Track = { ...track, id: "yt:dummyRad002", youtubeId: "dummyRad002", title: "次の曲" };
const view: PlayerView = { current: { track, liked: false, likedBy: 0 }, playing: true, position: 4, duration: 90,
  volume: 0.5, muted: false, queueIndex: 0, queueLength: 2, queueRevision: "revision", nearbyPeers: 0,
  onlinePeers: 0, network: "offline", needsGesture: false, overlayEnabled: true };
const radio = { seed: { kind: "track" as const, track }, startedAt: 10 };
const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() });
const container = document.createElement("div");
const message = vi.fn();
let popupState: PlayerView;

beforeEach(() => {
  popupState = view;
  message.mockReset().mockImplementation(async (request: { type: string }) => {
    if (request.type === "popup-state") return { ok: true, state: popupState, settings: { playbackTarget: "panel" } };
    if (request.type === "queue-state") return { ok: true, queue: [track, next], queueIndex: 0, revision: "revision" };
    if (request.type === "lyrics-get" || request.type === "lyrics-state") return { status: "not-found", enabled: true };
    return { ok: true };
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage: message }, storage: { onChanged: event() }, permissions: { onRemoved: event() } });
  document.body.append(container);
});
afterEach(() => {
  act(() => render(null, container));
  document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true }));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const button = (text: string, root: ParentNode = container) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === text);
async function settled() { for (let count = 0; count < 5; count++) await Promise.resolve(); }

describe("radio helpers", () => {
  it("names radios from their starting point", () => {
    expect(radioName({ kind: "track", track })).toBe("夜の曲 のラジオ");
    expect(radioName({ kind: "artist", artist: "ダミー歌手" })).toBe("ダミー歌手 のラジオ");
    expect(radioName({ kind: "taste" })).toBe("あなた向けラジオ");
    expect(radioName({ kind: "preset", id: "chill" })).toBe("落ち着きのラジオ");
    expect(radioName({ kind: "preset", id: "dummy-newer" } as never)).toBe("あなた向けラジオ");
  });

  it("names preset radios in the display language", () => {
    const original = globalThis.chrome;
    try {
      vi.stubGlobal("chrome", { ...original, i18n: { getUILanguage: () => "en" } });
      expect(radioName({ kind: "preset", id: "workout" })).toBe("Workout radio");
      vi.stubGlobal("chrome", { ...original, i18n: { getUILanguage: () => "zh-CN" } });
      expect(radioName({ kind: "preset", id: "workout" })).toBe("运动电台");
    } finally {
      vi.stubGlobal("chrome", original);
    }
  });

  it("reports each radio end once within a page without session storage, and skips old ends", async () => {
    let now = 1_000_000;
    const notice = createRadioEndedNotice(() => now, () => undefined);
    expect(await notice(undefined)).toBe(false);
    expect(await notice({ reason: "exhausted", at: now - 10 })).toBe(true);
    expect(await notice({ reason: "exhausted", at: now - 10 })).toBe(false);
    now += 5_000;
    expect(await notice({ reason: "exhausted", at: now })).toBe(true);
    const late = createRadioEndedNotice(() => now, () => undefined);
    expect(await late({ reason: "exhausted", at: now - RADIO_ENDED_NOTICE_MS - 1 })).toBe(false);
  });

  it("reports each radio end once across pages through session storage", async () => {
    const now = 2_000_000;
    const stored: Record<string, unknown> = {};
    const session = { get: vi.fn(async (key: string) => ({ [key]: stored[key] })), set: vi.fn(async (items: object) => { Object.assign(stored, items); }) };
    const ended = { reason: "exhausted" as const, at: now - 10 };
    expect(await createRadioEndedNotice(() => now, () => session as never)(ended)).toBe(true);
    expect(stored).toEqual({ [RADIO_ENDED_NOTIFIED_KEY]: ended.at });
    // A page opened later sees the same end as already announced.
    expect(await createRadioEndedNotice(() => now, () => session as never)(ended)).toBe(false);
    expect(await createRadioEndedNotice(() => now, () => session as never)({ ...ended, at: now })).toBe(true);
    // A failing session falls back to deduplicating within the page.
    const broken = { get: vi.fn(async () => { throw new Error("unavailable"); }), set: vi.fn() };
    const fallback = createRadioEndedNotice(() => now, () => broken as never);
    expect(await fallback(ended)).toBe(true);
    expect(await fallback(ended)).toBe(false);
  });

  it("offers an artist radio only for names the background accepts", () => {
    expect(artistRadioAvailable(track)).toBe(true);
    expect(artistRadioAvailable({ ...track, artist: "a".repeat(RADIO_MAX_ARTIST_LENGTH) })).toBe(true);
    expect(artistRadioAvailable({ ...track, artist: "a".repeat(RADIO_MAX_ARTIST_LENGTH + 1) })).toBe(false);
    expect(artistRadioAvailable({ ...track, artist: "  " })).toBe(false);
    expect(artistRadioAvailable({ ...track, localAudioId: "ai:dummy" })).toBe(false);
  });

  it("treats only a synced member as following and limits candidates to consented sources", () => {
    expect(listenFollowing(undefined)).toBe(false);
    expect(listenFollowing({ role: "member", status: "waiting", selfDid: "a", hostDid: "b", members: [] })).toBe(false);
    expect(listenFollowing({ role: "host", status: "synced", selfDid: "a", hostDid: "a", members: [] })).toBe(false);
    expect(listenFollowing({ role: "member", status: "synced", selfDid: "a", hostDid: "b", members: [] })).toBe(true);
    const recommendations = [{ track, score: 1, likedBy: 1, reasons: [] }];
    const friendState = { friends: [{ did: "did:key:dummy", name: "dummy", addedAt: 1, online: false }],
      libraries: { "did:key:dummy": { rev: 1, receivedAt: 1, tracks: [{ track, liked: true, plays: 1 }] },
        "did:key:removed": { rev: 1, receivedAt: 1, tracks: [{ track: next, liked: true, plays: 1 }] } } };
    expect(radioCandidateSources({ library: [], recommendations, friendState }))
      .toEqual({ library: [], recommendations: [], friends: [{ tracks: [{ track, liked: true, plays: 1 }] }] });
    expect(radioCandidateSources({ library: [], recommendations, consent: { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false } }).recommendations)
      .toBe(recommendations);
  });

  it("shows the radio name where the player shows its source", () => {
    const data = { library: [], recommendations: [], settings: defaultSettings, playlists: emptyPlaylists(),
      player: { queue: [track], queueIndex: 0, source: "radio" as const }, radio: { ...radio, history: [] } };
    const result = createPlayerView(data, { playing: true, position: 0, duration: 0, needsGesture: false }, {}, new Set(), "offline");
    expect(result).toMatchObject({ sourceName: "夜の曲 のラジオ", radio });
    expect(createPlayerView({ ...data, player: { ...data.player, source: "mix" } }, { playing: true, position: 0, duration: 0, needsGesture: false }, {}, new Set(), "offline"))
      .not.toHaveProperty("radio");
  });
});

describe("track menus", () => {
  const mount = async (props: Parameters<typeof QueueTrackActions>[0]) => {
    await act(async () => { render(createElement(QueueTrackActions, props), container); });
  };

  it("starts a track or artist radio with the right seed next to the queue actions", async () => {
    const send = vi.fn(async () => true);
    await mount({ track, pending: false, send, radio: { artist: true } });
    const group = container.querySelector('[role="group"]')!;
    expect([...group.querySelectorAll("button")].map(node => node.textContent))
      .toEqual(["次に再生", "キューに追加", "この曲のラジオ", "このアーティストのラジオ"]);
    await act(async () => button("この曲のラジオ")!.click());
    expect(send).toHaveBeenLastCalledWith({ type: "radio-start", seed: { kind: "track", track } }, "ラジオを始めました。");
    await act(async () => button("このアーティストのラジオ")!.click());
    expect(send).toHaveBeenLastCalledWith({ type: "radio-start", seed: { kind: "artist", artist: "ダミー歌手" } }, "ラジオを始めました。");
  });

  it("offers only a track radio for friends' tracks and none without radio options", async () => {
    const send = vi.fn(async () => true);
    await mount({ track, pending: false, send, radio: {} });
    expect(button("この曲のラジオ")).toBeDefined();
    expect(button("このアーティストのラジオ")).toBeUndefined();
    await mount({ track, pending: false, send });
    expect(button("この曲のラジオ")).toBeUndefined();
    await mount({ track: { ...track, artist: " ", localAudioId: undefined }, pending: false, send, radio: { artist: true } });
    expect(button("このアーティストのラジオ")).toBeUndefined();
  });

  it("cannot start a radio while following a listen-together host", async () => {
    const send = vi.fn(async () => true);
    await mount({ track, pending: false, send, radio: { artist: true, following: true } });
    for (const label of ["この曲のラジオ", "このアーティストのラジオ"]) {
      const node = button(label)!;
      expect(node.disabled).toBe(false);
      expect(node.getAttribute("aria-disabled")).toBe("true");
      expect(document.getElementById(node.getAttribute("aria-describedby")!)?.textContent).toBe("一緒に聴いている間は、ホストだけがラジオを始められます。");
      node.focus();
      expect(document.activeElement).toBe(node);
      await act(async () => node.click());
    }
    expect(send).not.toHaveBeenCalled();
    expect(button("次に再生")!.disabled).toBe(false);
  });
});

describe("home", () => {
  const library = Array.from({ length: 6 }, (_, index) => ({ track: song(index + 1), addedAt: index + 1, plays: 1,
    liked: true, disliked: false, skips: 0, shared: false }));
  const mount = async (radio: { available: boolean; following: boolean; start: () => void }) => {
    await act(async () => {
      render(createElement(Home, { library, mixes: [], mixTracks: {}, playlists: emptyPlaylists(), recommendations: [],
        friendLibraries: {}, pending: false, play: vi.fn(), send: vi.fn(), openLibraryAdd: vi.fn(), openPrivacy: vi.fn(), radio }), container);
    });
  };

  it("starts a radio for you", async () => {
    const start = vi.fn();
    await mount({ available: true, following: false, start });
    const radioButton = button("あなた向けラジオ")!;
    expect(radioButton.disabled).toBe(false);
    expect(radioButton.querySelector("svg")).not.toBeNull();
    await act(async () => radioButton.click());
    expect(start).toHaveBeenCalledOnce();
  });

  it("hides the radio card while the library is empty", async () => {
    await act(async () => {
      render(createElement(Home, { library: [], mixes: [], mixTracks: {}, playlists: emptyPlaylists(),
        recommendations: [{ track: song(1), score: 1, likedBy: 1, reasons: [] }], friendLibraries: {}, pending: false, play: vi.fn(),
        send: vi.fn(), openLibraryAdd: vi.fn(), openPrivacy: vi.fn(), radio: { available: true, following: false, start: vi.fn() } }), container);
    });
    expect(container.querySelector(".home-shelf")).not.toBeNull();
    expect(container.querySelector(".home-radio")).toBeNull();
  });

  it("explains why a radio for you cannot start", async () => {
    await mount({ available: false, following: false, start: vi.fn() });
    const radioButton = button("あなた向けラジオ")!;
    expect(radioButton.disabled).toBe(true);
    const reason = document.getElementById(radioButton.getAttribute("aria-describedby")!);
    expect(reason?.textContent).toBe("ラジオを始めるには、曲があと少し必要です。ライブラリに曲を追加するか、おすすめを受け取ってください。");
    await mount({ available: true, following: true, start: vi.fn() });
    expect(button("あなた向けラジオ")!.disabled).toBe(true);
    expect(container.textContent).toContain("ホストだけがラジオを始められます");
  });
});

describe("now playing", () => {
  const mount = async (state: PlayerView, send = vi.fn(async () => true), following = false) => {
    await act(async () => {
      render(createElement(NowPlaying, { state, library: [], recommendations: [], send, following }), container);
    });
    return send;
  };

  it("starts a radio from the current track", async () => {
    const send = await mount(view);
    await act(async () => button("この曲のラジオ")!.click());
    expect(send).toHaveBeenCalledWith({ type: "radio-start", seed: { kind: "track", track } }, "ラジオを始めました。");
  });

  it("shows the radio name before the AI track label", async () => {
    await mount({ ...view, current: { track: { ...track, localAudioId: "ai:dummy" }, liked: false, likedBy: 0 }, radio, sourceName: "夜の曲 のラジオ" });
    expect(container.querySelector(".now-playing-details .description")?.textContent).toBe("夜の曲 のラジオ");
    await mount({ ...view, current: { track: { ...track, localAudioId: "ai:dummy" }, liked: false, likedBy: 0 } });
    expect(container.querySelector(".now-playing-details .description")?.textContent).toBe("AI で作った曲");
  });

  it("disables the entry while following and shows and stops a playing radio", async () => {
    await mount(view, vi.fn(async () => true), true);
    expect(button("この曲のラジオ")!.disabled).toBe(true);
    const send = await mount({ ...view, radio, sourceName: "夜の曲 のラジオ" });
    expect(button("この曲のラジオ")).toBeUndefined();
    expect(container.querySelector('[role="group"][aria-label="ラジオ再生中: 夜の曲 のラジオ"]')).not.toBeNull();
    expect(container.querySelector(".now-playing-details .description")?.textContent).toBe("夜の曲 のラジオ");
    await act(async () => button("ラジオを止める")!.click());
    expect(send).toHaveBeenCalledWith({ type: "radio-stop" }, "ラジオを止めました。今のキューはそのまま再生できます。");
  });
});

describe("queues", () => {
  it("shows the playing radio in the queue editor and stops it", () => {
    const stopRadio = vi.fn();
    const editor = createQueueEditor({ request: vi.fn(), stopRadio });
    document.body.append(editor.element);
    const status = editor.element.querySelector<HTMLElement>(".radio-status")!;
    editor.update([track], 0, "revision-1");
    expect(status.hidden).toBe(true);
    editor.update([track], 0, "revision-1", { seed: { kind: "taste" }, startedAt: 1 });
    expect(status.hidden).toBe(false);
    expect(status.getAttribute("aria-label")).toBe("ラジオ再生中: あなた向けラジオ");
    expect(status.textContent).toContain("あなた向けラジオ");
    button("ラジオを止める", status)!.click();
    expect(stopRadio).toHaveBeenCalledOnce();
    editor.update([track], 0, "revision-1");
    expect(status.hidden).toBe(true);
  });

  it("shows and stops a radio from the dashboard queue dialog", async () => {
    message.mockImplementation(async (request: { type: string }) => request.type === "queue-state"
      ? { ok: true, queue: [track, next], queueIndex: 0, revision: "revision", radio: { seed: { kind: "artist", artist: "ダミー歌手" }, startedAt: 2 } }
      : { ok: true });
    openDashboardQueue(); await settled();
    const dialog = document.querySelector("dialog")!;
    expect(dialog.querySelector(".radio-status")?.textContent).toContain("ダミー歌手 のラジオ");
    button("ラジオを止める", dialog)!.click(); await settled();
    expect(message).toHaveBeenCalledWith({ target: "background", type: "radio-stop" });
  });

  it("shows and stops a radio from the dashboard player bar", async () => {
    popupState = { ...view, radio };
    const onNotice = vi.fn();
    await act(async () => { render(createElement(PlayerBar, { onSettings: vi.fn(), onNotice }), container); });
    await act(async () => { await settled(); });
    const status = container.querySelector(".player-bar-radio")!;
    expect(status.getAttribute("aria-label")).toBe("ラジオ再生中: 夜の曲 のラジオ");
    await act(async () => { button("ラジオを止める", status)!.click(); await settled(); });
    expect(message).toHaveBeenCalledWith({ target: "background", type: "radio-stop" });
    expect(onNotice).toHaveBeenCalledWith("ラジオを止めました。今のキューはそのまま再生できます。");
  });
});

describe("repeat during a radio", () => {
  it("shows repeat all as inactive with an explanation but keeps the setting and the button", () => {
    const command = vi.fn();
    const modes = createPlaybackModes(command);
    const repeat = () => modes.element.querySelector<HTMLButtonElement>('[aria-label="リピート 全体"]')!;
    modes.update({ ...view, repeat: "all", radio });
    expect(repeat().classList.contains("radio-inactive")).toBe(true);
    expect(repeat().getAttribute("aria-pressed")).toBe("true");
    expect(repeat().getAttribute("aria-description")).toBe("ラジオ中は、全体のリピートが効きません。曲は自動で追加されます。");
    expect(repeat().title).toBe(repeat().getAttribute("aria-description"));
    expect(repeat().disabled).toBe(false);
    repeat().click();
    expect(command).toHaveBeenCalledWith("repeat");
    modes.update({ ...view, repeat: "all" });
    expect(repeat().classList.contains("radio-inactive")).toBe(false);
    expect(repeat().hasAttribute("aria-description")).toBe(false);
    modes.update({ ...view, repeat: "one", radio });
    expect(modes.element.querySelector('[aria-label="リピート 1 曲"]')!.classList.contains("radio-inactive")).toBe(false);
  });
});
