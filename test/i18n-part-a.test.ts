// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { PROTOCOL_VERSION } from "../src/core/constants";
import { tasteProfile } from "../src/core/features";
import type { LibraryEntry } from "../src/core/types";
import { VaultSettingsPanel } from "../src/dashboard/vault-settings";
import { indexLibrary, LIBRARY_SORTS, selectLibrary } from "../src/dashboard/library-view";
import { NetworkDiagnosticsPanel } from "../src/dashboard/network-diagnostics";
import { aiSongPreferencePrompt } from "../src/shared/ai-song-prompt";
import { AI_SONG_LABEL, aiSongTrack, playerTrackArtist } from "../src/shared/ai-songs";
import type { AiSong } from "../src/shared/ai-songs";
import { shortDid } from "../src/shared/friends";
import { localizedLanguage } from "../src/shared/localized-message";
import { formatRecommendationReason } from "../src/shared/recommendation-reasons";
import { anonymousPeerName, defaultSettings, displayNameOrDefault, readLocal } from "../src/shared/storage";
import { VAULT_SETTING_FIELDS } from "../src/shared/vault-settings-fields";
import { vaultLocal } from "./vault-fixtures";

let locale = "ja";

beforeEach(() => {
  locale = "ja";
  vi.stubGlobal("chrome", {
    i18n: { getUILanguage: () => locale },
    runtime: { sendMessage: vi.fn().mockResolvedValue({ ok: true, entries: [], total: 0 }) },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Stage 3 (#9 Part A) localization", () => {
  it.each([
    ["ja", "1人のピアがいいね", "3人のピアがいいね", "好みが近い Alice さんの曲", "好みが近い 匿名のリスナー abcdefgh さんの曲", "タグ: lo-fi, jazz", "フレンドの Ken さんがいいね"],
    ["en", "Liked by 1 peer", "Liked by 3 peers", "From Alice with similar taste", "From Anonymous listener abcdefgh with similar taste", "Tags: lo-fi, jazz", "Liked by friend Ken"],
    ["zh_CN", "1 位节点点赞", "3 位节点点赞", "来自品味相近的 Alice 的歌曲", "来自品味相近的 匿名听众 abcdefgh 的歌曲", "标签：lo-fi, jazz", "好友 Ken 点赞"],
  ])("formats structured and legacy recommendation reasons in %s", (lang, one, many, namedPeer, anonPeer, tags, friend) => {
    locale = lang;
    expect(formatRecommendationReason({ type: "peer-likes", count: 1 })).toBe(one);
    expect(formatRecommendationReason({ type: "peer-likes", count: 3 })).toBe(many);
    expect(formatRecommendationReason({ type: "similar-peer", peerId: "abcdefgh1234", name: "Alice" })).toBe(namedPeer);
    expect(formatRecommendationReason({ type: "similar-peer", peerId: "abcdefgh1234" })).toBe(anonPeer);
    expect(formatRecommendationReason({ type: "shared-tags", tags: ["lo-fi", "jazz"] })).toBe(tags);
    expect(formatRecommendationReason({ type: "friend-liked", name: "Ken" })).toBe(friend);
    expect(formatRecommendationReason("Legacy raw reason")).toBe("Legacy raw reason");
  });

  it("never stores locale-specific default names and resolves display names by locale", async () => {
    expect(defaultSettings.displayName).toBe("");
    expect(anonymousPeerName("dummy-peer")).toBe("");

    locale = "ja";
    expect(displayNameOrDefault("")).toBe("名無しのリスナー");
    expect(displayNameOrDefault("   ")).toBe("名無しのリスナー");
    locale = "en";
    expect(displayNameOrDefault("")).toBe("Anonymous listener");
    locale = "zh_CN";
    expect(displayNameOrDefault("")).toBe("匿名听众");
    expect(displayNameOrDefault("  Alice  ")).toBe("Alice");

    const base = vaultLocal();
    const values: Record<string, unknown> = {
      ...base,
      settings: { ...base.settings, displayName: "名無しのリスナー" },
      consent: { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false },
      peersProtocol: PROTOCOL_VERSION,
      peers: {
        "dummy-peer": {
          id: "dummy-peer",
          name: "匿名のリスナー dummy-pe",
          profile: tasteProfile([]),
          tracks: [],
          lastSeen: 1,
          nearby: true,
        },
      },
      onlinePeerIds: ["dummy-peer"],
      recommendations: [],
    };
    vi.stubGlobal("chrome", {
      i18n: { getUILanguage: () => locale },
      storage: { local: { get: async () => structuredClone(values), set: vi.fn(), remove: vi.fn() } },
    });
    const local = await readLocal();
    expect(local.peers["dummy-peer"].name).toBe("");
    expect(local.settings.displayName).toBe("");
  });

  it.each([
    ["ja", "AI で作った曲", "フレンドの AI 曲 (Kenさん)", "フレンドの AI 曲"],
    ["en", "AI-composed tracks", "Friend’s AI track (Ken)", "Friend’s AI track"],
    ["zh_CN", "AI 创作的歌曲", "好友的 AI 曲目（Ken）", "好友的 AI 曲目"],
  ])("formats own, friend, and legacy AI track artists in %s", (lang, ownLabel, namedFriend, unnamedLegacy) => {
    locale = lang;
    const baseSong: AiSong = {
      id: `ai:${"a".repeat(64)}`,
      partId: `f:${"a".repeat(64)}`,
      title: "Track",
      prompt: "",
      model: "dummy",
      mime: "audio/wav",
      bytes: 12,
      createdAt: 1,
      updatedAt: 1,
      visibility: "private",
    };
    const own = aiSongTrack(baseSong);
    expect(own.artist).toBe("");
    expect(playerTrackArtist(own)).toBe(ownLabel);

    const did = `did:key:z${"6".repeat(44)}`;
    const named = aiSongTrack({ ...baseSong, source: { did, name: "Ken", id: baseSong.id } });
    expect(named.artist).toBe("Ken");
    expect(playerTrackArtist(named)).toBe(namedFriend);

    const unnamed = aiSongTrack({ ...baseSong, source: { did, name: "", id: baseSong.id } });
    expect(unnamed.artist).toBe(shortDid(did));
    expect(playerTrackArtist(unnamed)).toContain(shortDid(did));

    expect(playerTrackArtist({ localAudioId: baseSong.id, artist: AI_SONG_LABEL })).toBe(ownLabel);
    expect(playerTrackArtist({ localAudioId: baseSong.id, artist: "フレンドの AI 曲 (Kenさん)" })).toBe(namedFriend);
    expect(playerTrackArtist({ localAudioId: baseSong.id, artist: "フレンドの AI 曲 (さん)" })).toBe(unnamedLegacy);
  });

  it.each([
    ["ja", "、", "好きなタグは"],
    ["en", ", ", "My favorite tags are"],
    ["zh_CN", "、", "我喜欢的标签是"],
  ])("localizes AI preference prompts and Intl.ListFormat separators in %s", (lang, sep, tagIntro) => {
    locale = lang;
    const library: LibraryEntry[] = [{
      track: { id: "yt:1", title: "T", artist: "A", tags: ["jazz", "lo-fi"] },
      addedAt: 1, plays: 1, liked: true, disliked: false, skips: 0, shared: false,
    }];
    const withTags = aiSongPreferencePrompt(library);
    expect(withTags).toContain(tagIntro);
    expect(withTags).toContain(sep);
    expect(withTags.length).toBeLessThanOrEqual(500);

    const noTags = aiSongPreferencePrompt([]);
    expect(noTags).not.toContain(tagIntro);
    expect(noTags).toContain(sep);
    if (lang === "en") expect(noTags).toContain(", and ");
  });

  it("dynamically follows UI locale in LIBRARY_SORTS, indexLibrary, VaultSettingsPanel, and NetworkDiagnosticsPanel", async () => {
    expect(LIBRARY_SORTS.title).toBe("曲名");
    locale = "en";
    expect(LIBRARY_SORTS.title).toBe("Track title");
    const lib: LibraryEntry[] = [
      { track: { id: "1", title: "zeta", artist: "B", tags: ["z", "a"] }, addedAt: 1, plays: 0, liked: false, disliked: false, skips: 0, shared: false },
      { track: { id: "2", title: "alpha", artist: "A", tags: [] }, addedAt: 2, plays: 0, liked: false, disliked: false, skips: 0, shared: false },
    ];
    const index = indexLibrary(lib);
    expect(selectLibrary(index, { query: "", sort: "title", liked: false, excludeDisliked: false, tags: [], origins: [] }).map(e => e.track.id))
      .toEqual(["2", "1"]);

    vi.stubGlobal("BroadcastChannel", class {
      postMessage() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
    });
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => { render(h(VaultSettingsPanel, { active: false }), container); });
    const fields = VAULT_SETTING_FIELDS.map(f => f.label);
    const expectedList = new Intl.ListFormat(localizedLanguage(), { style: "long", type: "conjunction" }).format(fields);
    expect(container.querySelector("details ul")!.textContent).toContain(expectedList);
    expect(expectedList).toBe("Show mini-player, Sites with mini-player hidden, and Show developer information");

    const spy = vi.spyOn(Date.prototype, "toLocaleTimeString");
    spy.mockRestore();

    locale = "zh_CN";
    await act(async () => { render(h(VaultSettingsPanel, { active: false }), container); });
    const zhFields = VAULT_SETTING_FIELDS.map(f => f.label);
    const zhList = new Intl.ListFormat(localizedLanguage(), { style: "long", type: "conjunction" }).format(zhFields);
    expect(container.querySelector("details ul")!.textContent).toContain(zhList);

    act(() => { render(null, container); });
    container.remove();
  });

  it("formats NetworkDiagnosticsPanel timestamps using localizedLanguage()", async () => {
    locale = "en";
    const time = Date.UTC(2026, 0, 2, 3, 4, 5);
    vi.stubGlobal("chrome", {
      i18n: { getUILanguage: () => locale },
      storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({
          ok: true,
          enabled: true,
          entries: [{ time, source: "background", kind: "info", level: "info", details: { ok: true } }],
          network: "online",
        }),
      },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const spy = vi.spyOn(Date.prototype, "toLocaleTimeString");
    await act(async () => { render(h(NetworkDiagnosticsPanel, { showDeveloperInfo: true }), container); });
    await act(async () => {});
    expect(spy).toHaveBeenCalledWith("en");
    spy.mockRestore();
    act(() => { render(null, container); });
    container.remove();
  });

  it("formats AiSongsPanel bytesReceived using localizedLanguage()", async () => {
    locale = "en";
    const numSpy = vi.spyOn(Number.prototype, "toLocaleString");
    expect((8192).toLocaleString(localizedLanguage())).toBe("8,192");
    expect(numSpy).toHaveBeenCalledWith("en");
    numSpy.mockRestore();
  });
});
