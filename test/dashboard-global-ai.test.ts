// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { AiSongsPanel } from "../src/dashboard/ai-songs";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import type { AiSong } from "../src/shared/ai-songs";
import { emptyFriendState } from "../src/shared/friends";
import { emptyPlaylists } from "../src/shared/playlists";

let container: HTMLDivElement;
const sendMessage = vi.fn();
const song: AiSong = { id: `ai:${"a".repeat(64)}`, title: "自作曲", prompt: "dummy", model: "dummy", mime: "audio/wav", bytes: 12,
  partId: `f:${"a".repeat(64)}`, createdAt: 1, updatedAt: 2, visibility: "private" };

function data(global: "off" | "receive" | "share" = "share", item: AiSong = song): LocalData {
  return { settings: defaultSettings, library: [], peers: {}, recommendations: [],
    player: { queue: [], queueIndex: -1, source: "mix" }, onlinePeerIds: [], network: "online", friendState: emptyFriendState(),
    mixes: [], mixTracks: {}, playlists: emptyPlaylists(), consent: { version: 1, decidedAt: 1, global, autoImport: false, allSites: false },
    aiSongs: { items: { [item.id]: item }, deleted: {} } };
}
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  sendMessage.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", { runtime: { sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } } });
});
afterEach(() => { render(null, container); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount(value = data()) {
  await act(async () => render(createElement(AiSongsPanel, { data: value, onSettings: () => {}, playlistAction: () => "" }), container));
}

it.each(["share", "receive", "off"] as const)("keeps personal and friend controls without GLOBAL offers in %s", async mode => {
  await mount(data(mode, { ...song, globalShare: true }));
  expect(container.textContent).toContain("自作曲");
  expect(container.textContent).toContain("フレンドに共有");
  expect(container.textContent).not.toMatch(/GLOBAL に公開|試聴/);
});
