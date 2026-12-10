import type { Track } from "../core/types";
import { localizedError } from "../shared/localized-message";
import type { QueueRequest } from "../shared/messages";
import type { PlayerState } from "../shared/storage";
import { playlistIndex, validatePlaylistTrack } from "./playlist-validation";

export const MAX_QUEUE_TRACKS = 500;

export function limitQueue(player: PlayerState): PlayerState {
  if (player.queue.length <= MAX_QUEUE_TRACKS) return player;
  const offset = Math.max(0, player.queueIndex - MAX_QUEUE_TRACKS + 1);
  const order = ranks(player).slice(offset, offset + MAX_QUEUE_TRACKS);
  const sorted = [...order].sort((a, b) => a - b);
  return { ...player, queue: player.queue.slice(offset, offset + MAX_QUEUE_TRACKS), queueIndex: player.queueIndex - offset,
    ...(player.queueOrder ? { queueOrder: order.map(rank => sorted.indexOf(rank)) } : {}) };
}

function denseRanks(order: readonly number[]): number[] {
  const sorted = [...order].sort((a, b) => a - b);
  return order.map(rank => sorted.indexOf(rank));
}

/**
 * Fits a radio queue into the limit: already played tracks are dropped from the front (never the
 * current one); only if that is not enough is the end of the queue cut. Ranks stay a permutation.
 */
function fitRadioQueue(queue: Track[], order: number[], queueIndex: number): { queue: Track[]; order: number[]; queueIndex: number } {
  const excess = queue.length - MAX_QUEUE_TRACKS;
  if (excess <= 0) return { queue, order, queueIndex };
  const dropped = Math.min(excess, Math.max(0, queueIndex));
  return { queue: queue.slice(dropped, dropped + MAX_QUEUE_TRACKS),
    order: denseRanks(order.slice(dropped, dropped + MAX_QUEUE_TRACKS)), queueIndex: queueIndex - dropped };
}

/**
 * Appends radio tracks after the whole queue, fitting it into the limit like `fitRadioQueue`.
 * Shuffled queues give the new tracks the next ranks, like queue-add.
 */
export function appendRadioTracks(player: PlayerState, tracks: readonly Track[]): PlayerState {
  if (!tracks.length) return player;
  const length = player.queue.length;
  const fitted = fitRadioQueue([...player.queue, ...tracks],
    [...ranks(player), ...tracks.map((_, index) => length + index)], player.queueIndex);
  return { ...player, queue: fitted.queue, queueIndex: fitted.queueIndex, ...(player.queueOrder ? { queueOrder: fitted.order } : {}) };
}

function ranks(player: PlayerState): number[] {
  const order = player.queueOrder;
  return order?.length === player.queue.length && new Set(order).size === order.length
    && order.every(value => Number.isInteger(value) && value >= 0 && value < order.length)
    ? [...order] : player.queue.map((_, index) => index);
}

export function shuffleQueue(player: PlayerState, enabled: boolean): PlayerState {
  if (enabled && player.queueOrder) return player;
  const order = ranks(player);
  const entries = player.queue.map((track, index) => ({ track, rank: order[index], current: index === player.queueIndex }));
  if (enabled) {
    const positions = entries.map((_, index) => index).filter(index => index !== player.queueIndex);
    for (let index = positions.length - 1; index > 0; index--) {
      const other = Math.floor(Math.random() * (index + 1));
      const a = positions[index], b = positions[other];
      [entries[a], entries[b]] = [entries[b], entries[a]];
    }
  } else entries.sort((a, b) => a.rank - b.rank);
  const { queueOrder: _order, ...state } = player;
  return { ...state, queue: entries.map(item => item.track), queueIndex: entries.findIndex(item => item.current),
    ...(enabled ? { queueOrder: entries.map(item => item.rank) } : {}) };
}

export function mutateQueue(player: PlayerState, request: Exclude<QueueRequest, { type: "queue-clear" | "queue-state" | "queue-select" }> | { type: "queue-clear" }): PlayerState {
  let queue = [...player.queue];
  let queueIndex = player.queueIndex;
  let order = ranks(player);
  const radio = player.source === "radio";
  switch (request.type) {
    case "queue-add": {
      // A radio makes room by dropping played tracks instead of rejecting the addition.
      if (!Array.isArray(request.tracks) || request.tracks.length === 0
        || request.tracks.length + (radio ? 0 : queue.length) > MAX_QUEUE_TRACKS
        || (request.next !== undefined && typeof request.next !== "boolean")) throw localizedError("playerQueueTheQueueCanHoldUpTo500Tracks");
      const tracks = request.tracks.map(validatePlaylistTrack);
      const position = request.next ? Math.max(0, queueIndex + 1) : queue.length;
      const rank = request.next && queueIndex >= 0 ? order[queueIndex] + 1 : queue.length;
      order = order.map(value => value >= rank ? value + tracks.length : value);
      order.splice(position, 0, ...tracks.map((_, index) => rank + index));
      queue.splice(position, 0, ...tracks);
      if (queueIndex < 0) queueIndex = 0;
      if (radio) ({ queue, order, queueIndex } = fitRadioQueue(queue, order, queueIndex));
      break;
    }
    case "queue-remove": {
      const index = playlistIndex(request.index, queue.length);
      const removed = order[index];
      queue.splice(index, 1);
      order.splice(index, 1);
      order = order.map(value => value > removed ? value - 1 : value);
      if (index < queueIndex) queueIndex--;
      else if (index === queueIndex) queueIndex = Math.min(queueIndex, queue.length - 1);
      break;
    }
    case "queue-move": {
      const from = playlistIndex(request.from, queue.length), to = playlistIndex(request.to, queue.length);
      queue.splice(to, 0, queue.splice(from, 1)[0]);
      order.splice(to, 0, order.splice(from, 1)[0]);
      if (queueIndex === from) queueIndex = to;
      else if (from < queueIndex && to >= queueIndex) queueIndex--;
      else if (from > queueIndex && to <= queueIndex) queueIndex++;
      break;
    }
    case "queue-clear": {
      const current = queue[queueIndex];
      queue.splice(0, queue.length, ...(current ? [current] : []));
      queueIndex = current ? 0 : -1;
      order = current ? [0] : [];
      break;
    }
    default: throw localizedError("playerQueueInvalidQueueOperation");
  }
  // Editing a radio queue keeps the radio; clearing or emptying it ends the radio.
  const source = radio && request.type !== "queue-clear" && queue.length > 0 ? "radio" : "mix";
  return { queue, queueIndex, source, ...(player.queueOrder ? { queueOrder: order } : {}) };
}
