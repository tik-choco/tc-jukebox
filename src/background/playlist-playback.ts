import type { LibraryEntry, Track } from "../core/types";
import { playlistTrackIdentity } from "../shared/playlists";
import type { PlaylistStore } from "../shared/playlists";
import type { PlayerState } from "../shared/storage";
import { limitQueue, shuffleQueue } from "./player-queue";

const prefix = "playlist:";

export function playlistSourceId(source: PlayerState["source"]): string | undefined {
  return source.startsWith(prefix) ? source.slice(prefix.length) : undefined;
}

export function shufflePlaylist(queue: Track[]): void {
  for (let index = queue.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [queue[index], queue[other]] = [queue[other], queue[index]];
  }
}

export function reconcilePlaylistQueue(
  player: PlayerState, previous: PlaylistStore, next: PlaylistStore, library: readonly LibraryEntry[],
): PlayerState {
  if (player.queueOrder) {
    const original = shuffleQueue(player, false);
    const reconciled = reconcilePlaylistQueue(original, previous, next, library);
    if (reconciled === original) return player;
    const remaining = new Set(reconciled.queue.map((_, index) => index));
    const order: number[] = [];
    for (const track of player.queue) {
      const match = [...remaining].find(index => reconciled.queue[index].id === track.id);
      if (match === undefined) continue;
      remaining.delete(match);
      order.push(match);
    }
    order.push(...remaining);
    return limitQueue({ ...reconciled, queue: order.map(index => reconciled.queue[index]),
      queueIndex: order.indexOf(reconciled.queueIndex), queueOrder: order });
  }
  const id = playlistSourceId(player.source);
  if (id === undefined) return player;
  const playlist = Object.hasOwn(next.items, id) ? next.items[id] : undefined;
  if (!playlist) {
    const { playlistShuffled: _shuffled, ...detached } = player;
    return { ...detached, source: "mix" };
  }
  const previousTracks = previous.items[id]?.tracks ?? [];
  const tracks = playlist.tracks;
  if (previousTracks.length === tracks.length && previousTracks.every((track, index) => tracks[index] === track)) return player;

  const identity = playlistTrackIdentity(library);
  const byId = new Map(tracks.map(track => [track.id, track]));
  const byKey = new Map<string, Track>();
  for (const track of tracks) {
    for (const key of identity(track)) if (!byKey.has(key)) byKey.set(key, track);
  }
  const findTrack = (track: Track) => byId.get(track.id)
    ?? [...identity(track)].map(key => byKey.get(key)).find(item => item !== undefined);

  // Keep the shuffled order on additions or removals. An explicit reorder switches to that order.
  let playlistShuffled = player.playlistShuffled;
  if (playlistShuffled) {
    const oldIds = new Set(previousTracks.map(track => track.id));
    const surviving = tracks.filter(track => oldIds.has(track.id));
    if (previousTracks.filter(track => byId.has(track.id)).some((track, index) => track.id !== surviving[index]?.id)) {
      playlistShuffled = undefined;
    }
  }
  const queue = [...tracks];
  if (playlistShuffled) {
    const remaining = new Set(tracks);
    const existing = player.queue.flatMap(track => {
      const match = findTrack(track);
      return match && remaining.delete(match) ? [match] : [];
    });
    queue.splice(0, queue.length, ...existing, ...remaining);
  }

  const current = player.queue[player.queueIndex];
  if (!current) return { queue, queueIndex: -1, source: player.source, ...(playlistShuffled ? { playlistShuffled } : {}) };
  const match = findTrack(current);
  const found = match ? queue.indexOf(match) : -1;
  const successor = found < 0
    ? player.queue.slice(player.queueIndex + 1).map(findTrack).find(track => track !== undefined)
    : undefined;
  const queueIndex = found >= 0 ? found : successor ? queue.indexOf(successor) : queue.length;
  queue.splice(queueIndex, found < 0 ? 0 : 1, current);
  return limitQueue({
    queue, queueIndex, source: player.source,
    ...(playlistShuffled ? { playlistShuffled } : {}),
    ...(found < 0 ? { playlistRetained: true } : {}),
  });
}

export function selectQueueIndex(player: PlayerState, index: number): PlayerState {
  if (!player.playlistRetained || index === player.queueIndex) return { ...player, queueIndex: index };
  const { playlistRetained: _retained, ...next } = player;
  const removedRank = player.queueOrder?.[player.queueIndex];
  return {
    ...next, queue: player.queue.filter((_, index) => index !== player.queueIndex),
    queueIndex: index > player.queueIndex ? index - 1 : index,
    ...(removedRank === undefined ? {} : { queueOrder: player.queueOrder!
      .filter((_, index) => index !== player.queueIndex).map(rank => rank > removedRank ? rank - 1 : rank) }),
  };
}
