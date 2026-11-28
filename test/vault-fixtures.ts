import type { LibraryEntry } from "../src/core/types";
import { emptyFriendState } from "../src/shared/friends";
import { emptyPlaylists } from "../src/shared/playlists";
import { defaultPlayer, defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";

export function vaultEntry(updatedAt = 2): LibraryEntry {
  return { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "Dummy Song", artist: "Dummy Artist", tags: [] },
    liked: true, disliked: false, plays: 2, skips: 1, shared: false, friendHidden: true, addedAt: 1, updatedAt,
    aliasKeys: ["dummy-alias"], lastPlayedAt: 2 };
}

export function vaultLocal(): LocalData {
  return { library: [vaultEntry()], libraryDeleted: {}, playlists: emptyPlaylists(), mixes: [], mixTracks: {},
    settings: { ...defaultSettings, ai: { ...defaultSettings.ai }, overlayHiddenSites: [] }, settingsUpdatedAt: 1,
    peers: {}, recommendations: [], overlayVisibilityTokens: {}, player: { ...defaultPlayer, queue: [] },
    onlinePeerIds: [], network: "offline", friendState: emptyFriendState() };
}
