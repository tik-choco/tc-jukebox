import { vi } from "vitest";
import type { Track } from "../src/core/types";
import { createPlaylistManager } from "../src/background/playlists";
import { emptyFriendState } from "../src/shared/friends";
import { emptyPlaylists } from "../src/shared/playlists";
import { defaultPlayer, defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";

export const song = (number = 1): Track => ({
  id: `yt:dummyVid${String(number).padStart(3, "0")}`, youtubeId: `dummyVid${String(number).padStart(3, "0")}`,
  title: `曲 ${number}`, artist: "ダミー", tags: ["rock"], durationSec: 120,
});

export function playlistHarness() {
  const data: LocalData = {
    library: [], peers: {}, recommendations: [], settings: defaultSettings, overlayVisibilityTokens: {},
    player: defaultPlayer, onlinePeerIds: [], network: "offline", friendState: emptyFriendState(),
    mixes: [], mixTracks: {}, playlists: emptyPlaylists(),
  };
  let tail: Promise<unknown> = Promise.resolve();
  const run = <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task);
    tail = result.catch(() => undefined);
    return result;
  };
  const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, structuredClone(patch)); });
  const manager = createPlaylistManager({ run, save, getData: () => data });
  return { data, save, ...manager };
}
