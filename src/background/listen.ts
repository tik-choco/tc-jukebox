import { targetPositionMs } from "../core/listen-together";
import type { ListenAction } from "../core/listen-together";
import type { Track } from "../core/types";
import { LISTEN_STORAGE_KEY } from "../shared/listen";
import type { ListenPlaybackReport, ListenSync, ListenView } from "../shared/listen";

/** A seek needs time to buffer; do not correct drift again before it settles. */
export const LISTEN_SEEK_COOLDOWN_MS = 10_000;

export interface ListenPlayer {
  listenPlayback(): Promise<ListenPlaybackReport | undefined>;
  followState(track: Track | null, playing: boolean, positionMs: number): Promise<void>;
  followDrift(track: Track, positionMs: number): Promise<boolean>;
  applyProposal(action: ListenAction): Promise<void>;
}

export function createListenController(dependencies: {
  player: ListenPlayer;
  report(playback: ListenPlaybackReport): Promise<unknown>;
  enqueue(task: () => Promise<unknown>): void;
  now?(): number;
}) {
  const now = dependencies.now ?? Date.now;
  let view: ListenView | undefined;
  let applied: string | undefined;
  let hostPlaying = false;
  let latest: ListenSync | undefined;
  let seekedAt = -Infinity;
  let queued = false;

  async function report() {
    if (view?.role !== "host") return;
    const playback = await dependencies.player.listenPlayback();
    if (playback) await dependencies.report(playback).catch(() => {});
  }

  async function follow(sync: ListenSync) {
    const { state, offsetMs } = latest = sync;
    hostPlaying = state.playback === "playing";
    const target = targetPositionMs(state, offsetMs, now());
    // Membership changes raise the revision too; only a playback change is applied again.
    const key = JSON.stringify([state.track?.id, state.playback, state.anchorMs, state.positionMs]);
    if (key !== applied) {
      applied = key;
      seekedAt = now();
      await dependencies.player.followState(state.track, hostPlaying, target);
    } else if (hostPlaying && state.track && now() - seekedAt >= LISTEN_SEEK_COOLDOWN_MS) {
      // A local pause is left alone until the host changes something; only drift is corrected here.
      if (await dependencies.player.followDrift(state.track, target)) seekedAt = now();
    }
  }

  async function set(next: ListenView | undefined) {
    if (next?.status !== "synced" || next.role !== "member") applied = latest = undefined;
    if (JSON.stringify(view) === JSON.stringify(next)) return;
    view = next;
    await chrome.storage.session?.set({ [LISTEN_STORAGE_KEY]: next ?? null });
  }

  return {
    /** Set only while following a present host: the host alone controls playback then. */
    get following(): { playing: boolean } | undefined {
      return view?.role === "member" && view.status === "synced" ? { playing: hostPlaying } : undefined;
    },
    /** What the host is playing and where it is right now. */
    get target(): { track: Track; positionMs: number } | undefined {
      return latest?.state.track && latest.state.playback === "playing"
        ? { track: latest.state.track, positionMs: targetPositionMs(latest.state, latest.offsetMs, now()) } : undefined;
    },
    get guestControl(): boolean { return view?.guestControl === true; },
    /** A member's proposal. The resulting player change is reported to the room like the host's own. */
    async proposed(action: ListenAction) {
      if (view?.role === "host" && view.guestControl) await dependencies.player.applyProposal(action);
    },
    /** In someone else's room, whether or not the host is currently reachable. */
    get member(): boolean { return view?.role === "member" && view.status !== "closed"; },
    async initialize() {
      const stored = (await chrome.storage.session.get(LISTEN_STORAGE_KEY))?.[LISTEN_STORAGE_KEY] as ListenView | null | undefined;
      view = stored ?? undefined;
    },
    async receive(next: ListenView | null, sync?: ListenSync) {
      await set(next ?? undefined);
      if (view?.role === "host") await report();
      else if (view?.role === "member" && view.status === "synced" && sync) await follow(sync);
    },
    /** The local player changed; coalesce bursts into one report to the room. */
    changed() {
      if (view?.role !== "host" || queued) return;
      queued = true;
      dependencies.enqueue(async () => { queued = false; await report(); });
    },
    /** The offscreen document that held the room is gone. */
    reset: () => set(undefined),
  };
}
