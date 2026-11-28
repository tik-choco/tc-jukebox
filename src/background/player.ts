import type { LibraryEntry, PeerState, Recommendation, Track } from "../core/types";
import { trackKeys } from "../core/recommender";
import type { PlaySource, PlayerCommand, PlayerView, YoutubeCommand, YoutubeInbound, YoutubeState } from "../shared/messages";
import type { PlaylistStore } from "../shared/playlists";
import type { LocalData, Settings } from "../shared/storage";
import { isVolume, VOLUME_STEP } from "../shared/volume";
import type { EmbedEvent } from "../shared/yt-embed";
import { createEmbedOutput } from "./embed-output";
import { createOverlayOutput } from "./overlay-output";
import { playlistSourceId, selectQueueIndex, shufflePlaylist } from "./playlist-playback";

export type QueueSource = PlaySource;
type SavedQueueData = {
  mixes?: readonly { id: string; name: string; trackKeys: readonly string[] }[];
  mixTracks?: Record<string, { tracks: Record<string, Track> }>;
  playlists?: PlaylistStore;
};
type AudioSettings = Pick<Settings, "volume" | "muted">;
export type PlayerData = Pick<LocalData, "library" | "recommendations" | "player" | "settings"> & SavedQueueData;
export type YoutubeMessage = YoutubeInbound;
export type { YoutubeState } from "../shared/messages";

function sameTrack(a: Track, b: Track): boolean {
  const keys = new Set(trackKeys(a));
  return trackKeys(b).some(key => keys.has(key));
}

export function buildMixQueue(library: readonly LibraryEntry[], recommendations: readonly Recommendation[]): Track[] {
  const liked = library.filter(entry => entry.liked && !entry.disliked).map(entry => entry.track);
  const suggested = recommendations.map(item => item.track);
  const result: Track[] = [];
  let libraryIndex = 0;
  let recommendationIndex = 0;
  while (libraryIndex < liked.length || recommendationIndex < suggested.length) {
    result.push(...liked.slice(libraryIndex, libraryIndex + 2));
    libraryIndex += 2;
    if (recommendationIndex < suggested.length) result.push(suggested[recommendationIndex++]);
  }
  return result.filter((track, index) => result.findIndex(other => sameTrack(track, other)) === index);
}

export function buildQueue(source: QueueSource, library: readonly LibraryEntry[], recommendations: readonly Recommendation[], saved: SavedQueueData = {}): Track[] {
  const playlistId = playlistSourceId(source);
  if (playlistId !== undefined) return [...(savedPlaylist(saved, playlistId)?.tracks ?? [])];
  if (source.startsWith("mix:")) {
    const id = source.slice(4);
    const mix = saved.mixes?.find(item => item.id === id);
    return (mix?.trackKeys ?? []).flatMap(key => {
      const track = saved.mixTracks?.[id]?.tracks[key];
      return track ? [track] : [];
    });
  }
  if (source === "mix") return buildMixQueue(library, recommendations);
  if (source === "library") return library.map(entry => entry.track);
  return recommendations.map(item => item.track);
}

function savedPlaylist(data: SavedQueueData, id: string) {
  const items = data.playlists?.items;
  return items && Object.hasOwn(items, id) ? items[id] : undefined;
}

export function isSkip(position: number, duration: number): boolean {
  return Number.isFinite(position) && Number.isFinite(duration) && duration > 0 && position / duration < 0.8;
}

export interface PlaybackStatus { playing: boolean; position: number; duration: number; needsGesture: boolean }
export function createPlayerView(data: PlayerData, playback: PlaybackStatus, peers: Record<string, PeerState>, onlinePeerIds: ReadonlySet<string>, network: PlayerView["network"]): PlayerView {
  const track = data.player.queue[data.player.queueIndex];
  const likedBy = track ? Object.values(peers).filter(peer => peer.tracks.some(item => item.rating >= 0.8 && sameTrack(item.track, track))).length : 0;
  const playlistId = playlistSourceId(data.player.source);
  const playlist = playlistId === undefined ? undefined : savedPlaylist(data, playlistId);
  return {
    current: track ? { track, liked: data.library.some(entry => entry.liked && sameTrack(entry.track, track)), likedBy } : undefined,
    ...playback,
    volume: data.settings.volume,
    muted: data.settings.muted,
    queueIndex: data.player.queueIndex,
    queueLength: data.player.queue.length,
    sourceName: playlist ? (playlist.name || "無題のプレイリスト")
      : data.player.source.startsWith("mix:") ? data.mixes?.find(mix => mix.id === data.player.source.slice(4))?.name : undefined,
    ...(playlist ? { playlistSource: true } : {}),
    nearbyPeers: Object.values(peers).filter(peer => peer.nearby && onlinePeerIds.has(peer.id)).length,
    onlinePeers: onlinePeerIds.size,
    network,
    overlayEnabled: data.settings.overlayEnabled,
    showDeveloperInfo: data.settings.showDeveloperInfo === true,
  };
}

export interface PlayerDependencies {
  getData(): Promise<PlayerData>;
  save(patch: Partial<Pick<PlayerData, "library" | "player" | "settings">>): Promise<void>;
  changed(): void;
  runSerialized?(task: () => Promise<void>): void;
  resolveVideo?(track: Track): Promise<string | undefined>;
}

export function createPlayerController(dependencies: PlayerDependencies) {
  let tabId: number | undefined;
  let playback: PlaybackStatus = { playing: false, position: 0, duration: 0, needsGesture: false };
  let resolvingTrackId: string | undefined;
  let playbackVideoId: string | undefined;
  let resolveTimer: ReturnType<typeof setTimeout> | undefined;
  const ports = new Map<number, chrome.runtime.Port>();
  const metadata = new Map<number, YoutubeState>();
  let generation = 0;
  let completedGeneration = -1;
  let wantsPlay = false;
  let awaitingPlayback = false;
  let resolveDeadline = 0;
  let pendingSeek: number | undefined;
  const embed = createEmbedOutput();
  const overlay = createOverlayOutput();
  let overlayPlayRequest = 0;
  let output: "embed" | "overlay" | "tab" = "tab";
  let embedFailedVideo: string | undefined;
  let hiddenOverlay: { id: number; since: number; waiting: boolean } | undefined;
  let visibilityTimer: ReturnType<typeof setTimeout> | undefined;

  function cancelVisibilityWait() {
    clearTimeout(visibilityTimer);
    hiddenOverlay = undefined;
  }

  async function transferVisibleOverlay() {
    if (!hiddenOverlay || output !== "overlay" || !overlay.hidden(hiddenOverlay.id)) return false;
    const target = overlay.visibleTarget(hiddenOverlay.since - 1_500);
    if (target === undefined) return false;
    const playing = wantsPlay;
    cancelVisibilityWait();
    await overlay.select(target, ++generation);
    await navigate({ position: playback.position, playing });
    return true;
  }

  async function waitForVisibleOverlay(id: number, since: number) {
    hiddenOverlay = { id, since, waiting: true };
    await sendCommand("pause");
    playback.playing = false;
    awaitingPlayback = wantsPlay;
    await persistSession();
    if (await transferVisibleOverlay()) return;
    const pending = hiddenOverlay;
    visibilityTimer = setTimeout(() => {
      const task = async () => {
        if (!pending || hiddenOverlay !== pending || output !== "overlay" || overlay.tabId !== pending.id) return;
        pending.waiting = false;
        if (wantsPlay) {
          awaitingPlayback = true;
          await sendCommand("play", undefined, true);
        }
        await persistSession();
      };
      if (dependencies.runSerialized) dependencies.runSerialized(task);
      else void task();
    }, Math.max(0, since + 1_500 - Date.now()));
  }

  function scheduleResolveTimeout() {
    const token = generation;
    resolveTimer = setTimeout(() => {
      const task = async () => { if (token === generation && resolvingTrackId) await next(false); };
      if (dependencies.runSerialized) dependencies.runSerialized(task);
      else void task();
    }, Math.max(0, resolveDeadline - Date.now()));
  }

  async function persistSession() {
    await chrome.storage.session.set({ playerOutput: output, playerOverlayTabId: overlay.tabId ?? null, playerTabId: tabId ?? null, playback, playbackVideoId: playbackVideoId ?? null, resolvingTrackId: resolvingTrackId ?? null, playerResolveDeadline: resolveDeadline, playerWantsPlay: wantsPlay, playerGeneration: generation, playerCompletedGeneration: completedGeneration });
    dependencies.changed();
  }
  function postTab(message: YoutubeCommand) {
    if (tabId === undefined) return;
    const port = ports.get(tabId);
    if (!port) return;
    try { port.postMessage(message); }
    catch { ports.delete(tabId); }
  }
  async function sendCommand(cmd: "play" | "pause" | "seek", value?: number, allowHidden = false) {
    if (output === "embed") { if (embed.available) embed.command(generation, cmd, value); return; }
    if (output === "overlay") { if (overlay.available) overlay.command(generation, cmd, value, allowHidden); return; }
    postTab({ type: "yt-cmd", cmd, value });
  }
  function applyTabAudio({ volume, muted }: AudioSettings) {
    postTab({ type: "yt-cmd", cmd: "audio", volume, muted });
  }
  async function updateAudio(previous: Settings, next: AudioSettings, fromEmbed = false) {
    const volumeChanged = next.volume !== previous.volume;
    const muteChanged = next.muted !== previous.muted;
    if (!volumeChanged && !muteChanged) return;
    await dependencies.save({ settings: { ...previous, volume: next.volume, muted: next.muted } });
    if (fromEmbed) return;
    if (output === "tab") { applyTabAudio(next); return; }
    const target = output === "embed" ? embed : overlay;
    if (!target.available) return;
    if (volumeChanged) target.command(generation, "volume", next.volume);
    if (muteChanged) target.command(generation, "mute", Number(next.muted));
  }
  async function stopTab() {
    if (tabId === undefined) return;
    const previousId = tabId;
    // Closing the owned tab unloads its media even if its content port is gone.
    try { await chrome.tabs.remove(previousId); }
    catch {
      // Missing tabs are already stopped. Any other failure must not start a second output.
      try { await chrome.tabs.get(previousId); }
      catch { tabId = undefined; return; }
      throw new Error("YouTube タブの停止を確認できませんでした。");
    }
    const port = ports.get(previousId);
    ports.delete(previousId);
    metadata.delete(previousId);
    port?.disconnect?.();
    tabId = undefined;
  }
  async function resolveTrack(track: Track, data: PlayerData): Promise<Track> {
    let videoId: string | undefined;
    try { videoId = await dependencies.resolveVideo?.(track); } catch { /* Continue with tab search. */ }
    if (!videoId || !/^[\w-]{11}$/.test(videoId)) return track;
    const resolved = (item: Track) => ({ ...item, youtubeId: videoId, id: `yt:${videoId}` });
    const library = data.library.map(entry => sameTrack(entry.track, track) ? { ...entry, track: resolved(entry.track) } : entry);
    const queue = data.player.queue.map(item => sameTrack(item, track) ? resolved(item) : item);
    await dependencies.save({ library, player: { ...data.player, queue } });
    return resolved(track);
  }
  async function navigate(options: { position?: number; playing?: boolean; forceTab?: boolean } = {}) {
    const previousHidden = hiddenOverlay;
    cancelVisibilityWait();
    const keepCompletion = options.playing === false && completedGeneration === generation;
    const token = ++generation;
    if (keepCompletion) completedGeneration = token;
    pendingSeek = undefined;
    if (tabId !== undefined) {
      const previousPort = ports.get(tabId);
      ports.delete(tabId);
      metadata.delete(tabId);
      previousPort?.disconnect?.();
    }
    clearTimeout(resolveTimer);
    resolvingTrackId = undefined;
    resolveDeadline = 0;
    const data = await dependencies.getData();
    const inPageAvailable = data.settings.inPagePlayback === "on" && overlay.selected;
    let track = data.player.queue[data.player.queueIndex];
    if (track && !track.youtubeId && (embed.available || inPageAvailable) && !options.forceTab) track = await resolveTrack(track, data);
    if (token !== generation) return;
    playbackVideoId = track?.youtubeId;
    playback = { playing: false, position: options.position ?? 0, duration: track?.durationSec ?? 0, needsGesture: false };
    wantsPlay = Boolean(track) && options.playing !== false;
    awaitingPlayback = wantsPlay;
    if (!track) { await persistSession(); return; }
    if (embed.available && track.youtubeId && track.youtubeId !== embedFailedVideo && !options.forceTab) {
      await stopTab();
      await overlay.stop(token);
      output = "embed";
      embed.load(token, track.youtubeId, playback.position, wantsPlay, data.settings.volume, data.settings.muted);
      await persistSession();
      return;
    }
    await embed.stop(token);
    if (inPageAvailable && track.youtubeId && track.youtubeId !== embedFailedVideo && !options.forceTab) {
      await stopTab();
      output = "overlay";
      if (wantsPlay) ++overlayPlayRequest;
      if (overlay.available) overlay.load(token, track.youtubeId, playback.position, wantsPlay, data.settings.volume, data.settings.muted);
      await persistSession();
      if (wantsPlay && overlay.tabId !== undefined && overlay.hidden(overlay.tabId)) {
        await waitForVisibleOverlay(overlay.tabId,
          previousHidden?.id === overlay.tabId ? previousHidden.since : Date.now());
      }
      return;
    }
    await overlay.stop(token);
    output = "tab";
    if (options.position) pendingSeek = options.position;
    const url = track.youtubeId
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(track.youtubeId)}`
      : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${track.artist} ${track.title}`)}&tcjb=resolve`;
    if (!track.youtubeId) { resolvingTrackId = track.id; resolveDeadline = Date.now() + 10_000; }
    if (tabId !== undefined) {
      try { await chrome.tabs.update(tabId, { url, active: data.settings.openPlayerInForeground }); }
      catch { tabId = undefined; }
    }
    if (tabId === undefined) tabId = (await chrome.tabs.create({ url, active: data.settings.openPlayerInForeground })).id;
    if (token !== generation) return;
    await persistSession();
    if (resolvingTrackId) scheduleResolveTimeout();
  }
  async function record(completed: boolean) {
    const data = await dependencies.getData();
    const track = data.player.queue[data.player.queueIndex];
    if (!track) return;
    const existing = data.library.find(entry => sameTrack(entry.track, track));
    if (existing) {
      if (completed) { existing.plays++; existing.lastPlayedAt = Date.now(); }
      else if (isSkip(playback.position, playback.duration)) existing.skips++;
      else return;
    } else if (completed) {
      data.library.push({ track, liked: false, disliked: false, shared: data.settings.shareByDefault, plays: 1, skips: 0, addedAt: Date.now(), lastPlayedAt: Date.now() });
    } else return;
    await dependencies.save({ library: data.library });
  }
  async function next(countSkip = true) {
    if (countSkip) await record(false);
    const data = await dependencies.getData();
    const nextIndex = data.player.queueIndex + 1;
    if (nextIndex >= data.player.queue.length) {
      clearTimeout(resolveTimer);
      resolvingTrackId = undefined;
      resolveDeadline = 0;
      playback.playing = false;
      wantsPlay = false;
      awaitingPlayback = false;
      await sendCommand("pause");
      if (data.player.playlistRetained) {
        const remaining = selectQueueIndex(data.player, nextIndex);
        await dependencies.save({ player: { ...remaining, queueIndex: -1 } });
        playback = { playing: false, position: 0, duration: 0, needsGesture: false };
      }
      await persistSession();
      return;
    }
    await dependencies.save({ player: selectQueueIndex(data.player, nextIndex) });
    await navigate();
  }
  async function handlePlayback(message: YoutubeState | Extract<YoutubeInbound, { type: "yt-ended" }>, track: Track, id?: number) {
    if (message.videoId !== (playbackVideoId ?? track.youtubeId)) return;
    if (message.ad || (message.type === "yt-ended" && (id !== undefined && metadata.get(id)?.ad))) return;
    if (message.type === "yt-ended") {
      if (completedGeneration === generation) return;
      await record(true);
      completedGeneration = generation;
      return next(false);
    }
    if (message.type !== "yt-state") return;
    // 完走後に YouTube 側の再生ボタンなどで同じ曲を頭から聴き直したら、新しい再生として次の完走を数える
    if (completedGeneration === generation && !message.paused && !message.ended
      && Number.isFinite(message.duration) && message.duration > 0 && message.currentTime < message.duration - 1.5) {
      completedGeneration = -1;
    }
    if (pendingSeek !== undefined && Number.isFinite(message.duration) && message.duration > 0 && (output === "embed" ? embed.available : output === "overlay" ? overlay.available : id !== undefined && ports.has(id))) {
      await sendCommand("seek", Math.min(pendingSeek, message.duration));
      pendingSeek = undefined;
    }
    playback = { playing: !message.paused && !message.ended, position: Number.isFinite(message.currentTime) ? Math.max(0, message.currentTime) : 0, duration: Number.isFinite(message.duration) ? Math.max(0, message.duration) : 0, needsGesture: message.paused ? playback.needsGesture : false };
    if (playback.playing) awaitingPlayback = false;
    if (awaitingPlayback && message.paused && !message.ended) {
      if (output === "tab") await sendCommand("play");
    } else if (!hiddenOverlay?.waiting) wantsPlay = playback.playing;
    await persistSession();
  }
  return {
    get tabId() { return tabId; },
    get panelAvailable() { return embed.available; },
    overlayState(id: number | undefined, port?: chrome.runtime.Port) {
      const state = output === "overlay" ? overlay.state(id, port) : undefined;
      return state ? { ...state, wantsPlay, playRequest: overlayPlayRequest } : undefined;
    },
    async overlayConnected(port: chrome.runtime.Port) {
      const replacing = output === "overlay" && overlay.replacesOwner(port);
      if (replacing) {
        await overlay.suspend(++generation);
        playback.playing = false;
      }
      overlay.connected(port);
      if (replacing) await persistSession();
    },
    async overlayVisibility(port: chrome.runtime.Port, visible: boolean, eligible = true, observedAt = Date.now()) {
      if (!overlay.reportVisibility(port, visible && eligible, observedAt)) return;
      const id = port.sender?.tab?.id;
      if (output !== "overlay" || id === undefined) return;
      if (visible && eligible) {
        if (id === overlay.tabId) {
          const resume = hiddenOverlay?.waiting && wantsPlay;
          cancelVisibilityWait();
          if (resume) await sendCommand("play");
          return;
        }
        await transferVisibleOverlay();
        return;
      }
      if (id !== overlay.tabId || hiddenOverlay || !wantsPlay) return;
      await waitForVisibleOverlay(id, observedAt);
    },
    async overlayDisconnected(port: chrome.runtime.Port) {
      if (!overlay.disconnected(port) || output !== "overlay") return;
      cancelVisibilityWait();
      await overlay.suspend(++generation);
      playback.playing = false;
      await persistSession();
    },
    async overlaySelect(id: number) {
      if (embed.available) return;
      const data = await dependencies.getData();
      if (data.settings.inPagePlayback !== "on") return;
      if (!data.player.queue.length && !buildMixQueue(data.library, data.recommendations).length) {
        throw new Error("再生できる曲がありません。ライブラリに曲を追加してください。");
      }
      await overlay.select(id, ++generation);
      embedFailedVideo = undefined;
      if (!data.player.queue.length) {
        output = "overlay";
        return this.play();
      }
      await navigate({ position: playback.position, playing: true });
    },
    async overlayClose(id: number) {
      if (id !== overlay.tabId) return;
      cancelVisibilityWait();
      const active = output === "overlay";
      await overlay.clear(active ? ++generation : generation);
      if (active) {
        output = "tab";
        playback.playing = false;
        playback.needsGesture = false;
        wantsPlay = false;
        awaitingPlayback = false;
      }
      await persistSession();
    },
    async overlayPause(id: number) {
      if (id !== overlay.tabId || output !== "overlay") return;
      cancelVisibilityWait();
      await sendCommand("pause");
      playback.playing = false; wantsPlay = false; awaitingPlayback = false;
      await persistSession();
    },
    async overlayUnavailable(id: number, key: string) {
      if (!await overlay.unavailable(id, key, generation)) return;
      cancelVisibilityWait();
      ++generation;
      playback.playing = false;
      awaitingPlayback = false;
      await persistSession();
    },
    overlayFrameStopped(port: chrome.runtime.Port, token: number) { overlay.stopped(port, token); },
    overlayFrameDisconnected(port: chrome.runtime.Port) { overlay.frameDisconnected(port); },
    async overlayFrameHidden(port: chrome.runtime.Port) {
      if (!overlay.detach(port) || output !== "overlay") return;
      playback.playing = false;
      await persistSession();
    },
    async overlayFrameReady(port: chrome.runtime.Port) {
      if (embed.available || output !== "overlay" || (await dependencies.getData()).settings.inPagePlayback !== "on"
        || !await overlay.attach(port, generation)) return false;
      await navigate({ position: playback.position, playing: playback.playing || wantsPlay });
      const owner = overlay.owner();
      if (owner && overlay.tabId !== undefined && overlay.hidden(overlay.tabId)) await this.overlayVisibility(owner, false);
      return true;
    },
    panelStopped(port: chrome.runtime.Port, token: number) { embed.stopped(port, token); },
    panelDisconnected(port: chrome.runtime.Port) { embed.disconnected(port); },
    async panelReady(port: chrome.runtime.Port) {
      if (embed.owns(port)) return;
      await embed.attach(port, generation);
      embedFailedVideo = undefined;
      const data = await dependencies.getData();
      if (data.player.queue[data.player.queueIndex]) {
        await navigate({ position: playback.position, playing: playback.playing || wantsPlay });
      } else {
        output = "embed";
        await persistSession();
      }
    },
    async panelHidden(port: chrome.runtime.Port) {
      if (!embed.detach(port)) return;
      if (output === "tab") await stopTab();
      if (completedGeneration === generation) completedGeneration = generation + 1;
      ++generation;
      clearTimeout(resolveTimer);
      resolvingTrackId = undefined;
      resolveDeadline = 0;
      pendingSeek = undefined;
      playback.playing = false;
      playback.needsGesture = false;
      wantsPlay = false;
      awaitingPlayback = false;
      await persistSession();
    },
    async handleEmbed(port: chrome.runtime.Port, token: number, event: EmbedEvent) {
      if (!(output === "embed" && embed.owns(port) || output === "overlay" && overlay.owns(port)) || token !== generation) return;
      if (event.type === "volume") {
        if (!isVolume(event.volume) || typeof event.muted !== "boolean") return;
        const { settings } = await dependencies.getData();
        return updateAudio(settings, event, true);
      }
      if (event.type === "error") {
        embedFailedVideo = playbackVideoId;
        return navigate({ position: playback.position, playing: playback.playing || wantsPlay, forceTab: true });
      }
      if (event.type === "blocked") {
        cancelVisibilityWait();
        playback.playing = false;
        playback.needsGesture = true;
        wantsPlay = false;
        awaitingPlayback = false;
        return persistSession();
      }
      if (event.type !== "state") return;
      const data = await dependencies.getData();
      const track = data.player.queue[data.player.queueIndex];
      if (!track) return;
      const message: YoutubeState = { ...event, type: "yt-state", meta: { title: track.title, channel: track.artist, keywords: [] } };
      await handlePlayback(message, track);
      if (event.ended && event.videoId === playbackVideoId) await handlePlayback({ type: "yt-ended", videoId: event.videoId }, track);
    },
    metadataForTab(id: number) { return metadata.get(id); },
    async updateLibraryTrack(
      library: LibraryEntry[], previous: Track, updated: Track, duplicates: readonly Track[] = [], persist = dependencies.save,
    ) {
      const { player } = await dependencies.getData();
      const originals = [previous, ...duplicates];
      const matches = (track: Track) => (updated.youtubeId !== undefined && track.youtubeId === updated.youtubeId)
        || (duplicates.length > 0 && originals.some((original) => track.id === original.id
          || (track.youtubeId !== undefined && track.youtubeId === original.youtubeId)))
        || ((!track.youtubeId || track.youtubeId === updated.youtubeId) && originals.some((original) => sameTrack(track, original)));
      const current = player.queue[player.queueIndex];
      const currentMatches = current && matches(current);
      const resolving = currentMatches && current.id === resolvingTrackId;
      if ((tabId !== undefined || output === "embed" || output === "overlay") && currentMatches && current.youtubeId && current.youtubeId !== updated.youtubeId) {
        playbackVideoId ??= current.youtubeId;
        await persistSession();
      }
      const queue = player.queue.map((track) => matches(track) ? updated : track);
      await persist(queue.some((track, index) => track !== player.queue[index])
        ? { library, player: { ...player, queue } }
        : { library });
      if (resolving && updated.youtubeId) await navigate();
      else if (resolving && updated.id !== resolvingTrackId) {
        resolvingTrackId = updated.id;
        await persistSession();
      }
    },
    async initialize() {
      const data = await dependencies.getData();
      const session = await chrome.storage.session.get(["playerOutput", "playerOverlayTabId", "playerTabId", "playback", "playbackVideoId", "resolvingTrackId", "playerWantsPlay", "playerResolveDeadline", "playerGeneration", "playerCompletedGeneration"]);
      if (typeof session.playerGeneration === "number" && Number.isSafeInteger(session.playerGeneration) && session.playerGeneration >= 0) generation = session.playerGeneration;
      if (typeof session.playerCompletedGeneration === "number" && Number.isSafeInteger(session.playerCompletedGeneration) && session.playerCompletedGeneration >= 0) completedGeneration = session.playerCompletedGeneration;
      if (typeof session.playerTabId === "number") {
        try { await chrome.tabs.get(session.playerTabId); tabId = session.playerTabId; } catch { tabId = undefined; }
      }
      if (session.playback && (tabId !== undefined || session.playerOutput === "tab")) {
        playback = session.playback as PlaybackStatus;
        if (tabId === undefined) playback = { ...playback, playing: false, needsGesture: false };
      }
      if (session.playerOutput === "embed") {
        output = "embed";
        if (session.playback) playback = { ...session.playback as PlaybackStatus, playing: false, needsGesture: false };
        // A restored worker waits for the visible panel to reconnect before sending media commands.
        tabId = undefined;
      }
      if (session.playerOutput === "overlay" && typeof session.playerOverlayTabId === "number") {
        if (session.playback) playback = { ...session.playback as PlaybackStatus, playing: false, needsGesture: false };
        if (data.settings.inPagePlayback === "on") {
          try {
            await chrome.tabs.get(session.playerOverlayTabId);
            overlay.restore(session.playerOverlayTabId);
            output = "overlay";
          } catch { /* The selected page has been closed. */ }
        }
      }
      playbackVideoId = typeof session.playbackVideoId === "string" && /^[\w-]{11}$/.test(session.playbackVideoId)
        ? session.playbackVideoId : data.player.queue[data.player.queueIndex]?.youtubeId;
      wantsPlay = (tabId !== undefined || output === "overlay") && session.playerWantsPlay === true;
      awaitingPlayback = wantsPlay;
      if (tabId !== undefined && typeof session.resolvingTrackId === "string") {
        resolvingTrackId = session.resolvingTrackId;
        resolveDeadline = typeof session.playerResolveDeadline === "number" ? session.playerResolveDeadline : Date.now();
        scheduleResolveTimeout();
      }
    },
    async connectYoutube(port: chrome.runtime.Port) {
      const id = port.sender?.tab?.id;
      if (id === undefined) return;
      ports.set(id, port);
      port.onDisconnect.addListener(() => {
        if (ports.get(id) !== port) return;
        ports.delete(id);
        if (id !== tabId) return;
        playback.playing = false;
        const task = async () => { await persistSession(); };
        if (dependencies.runSerialized) dependencies.runSerialized(task);
        else void task();
      });
      if (output !== "tab" || id !== tabId || resolvingTrackId) return;
      const { settings } = await dependencies.getData();
      if (ports.get(id) !== port || id !== tabId) return;
      applyTabAudio(settings);
      postTab({ type: "yt-cmd", cmd: wantsPlay ? "play" : "pause" });
    },
    async play(source: QueueSource = "mix", index = 0, trackId?: string, forceTab = false, shuffle?: boolean) {
      const data = await dependencies.getData();
      const queue = buildQueue(source, data.library, data.recommendations, data);
      if (!queue.length) throw new Error("再生できる曲がありません。ライブラリに曲を追加してください。");
      const playlist = playlistSourceId(source) !== undefined;
      if (playlist && (!Number.isInteger(index) || index < 0 || index >= queue.length
        || (trackId !== undefined && (typeof trackId !== "string" || !trackId || trackId.length > 200))
        || (shuffle !== undefined && typeof shuffle !== "boolean") || (shuffle && (trackId !== undefined || index !== 0)))) {
        throw new Error("プレイリストの再生位置が不正です。");
      }
      const playlistShuffled = playlist && shuffle === true;
      if (playlistShuffled) shufflePlaylist(queue);
      const found = trackId ? queue.findIndex(track => track.id === trackId) : index;
      if (trackId && found < 0) throw new Error("再生する曲が見つかりません。");
      const queueIndex = Math.max(0, Math.min(found, queue.length - 1));
      await dependencies.save({ player: { queue, queueIndex, source, ...(playlistShuffled ? { playlistShuffled: true } : {}) } });
      await navigate({ forceTab });
    },
    async startFromMiniPlayer(forceTab: boolean) {
      if ((playback.playing || wantsPlay) && (!forceTab || output === "tab")) return;
      if (!forceTab) return this.command("toggle");
      const { player } = await dependencies.getData();
      if (!player.queue.length || player.queueIndex < 0) return this.play(player.source === "friend" ? "mix" : player.source, 0, undefined, true);
      await navigate({ position: completedGeneration === generation ? 0 : playback.position, forceTab: true });
    },
    async overlayPlaybackDisabled() {
      if (overlay.tabId !== undefined) await this.overlayClose(overlay.tabId);
    },
    async playFriendTrack(track: Track) {
      await dependencies.save({ player: { queue: [track], queueIndex: 0, source: "friend" } });
      await navigate();
    },
    async command(cmd: PlayerCommand, value?: number) {
      const data = await dependencies.getData();
      if (cmd === "volume") {
        if (!isVolume(value)) throw new Error("音量は 0〜100 の範囲で指定してください。");
        return updateAudio(data.settings, { volume: value, muted: data.settings.muted });
      }
      if (cmd === "mute") return updateAudio(data.settings, { volume: data.settings.volume, muted: !data.settings.muted });
      if (cmd === "select") {
        if (value === undefined || !Number.isInteger(value) || value < 0 || value >= data.player.queue.length) return;
        if (value !== data.player.queueIndex) await record(false);
        await dependencies.save({ player: selectQueueIndex(data.player, value) });
        return navigate();
      }
      if (cmd === "next") return next();
      if (cmd === "prev") {
        if (playback.position >= 5) { await sendCommand("seek", 0); playback.position = 0; return persistSession(); }
        await dependencies.save({ player: selectQueueIndex(data.player, Math.max(0, data.player.queueIndex - 1)) });
        return navigate();
      }
      if (cmd === "seek") {
        if (typeof value === "number" && Number.isFinite(value)) {
          const position = Math.max(0, playback.duration > 0 ? Math.min(value, playback.duration) : value);
          if (output === "overlay" || output === "embed" && embed.available) {
            playback.position = position;
            await sendCommand("seek", position);
            await persistSession();
          }
          else if (tabId === undefined || !ports.has(tabId)) {
            await navigate();
            pendingSeek = position;
          } else await sendCommand("seek", position);
        }
        return;
      }
      if (cmd === "like") {
        const track = data.player.queue[data.player.queueIndex];
        if (!track) return;
        const entry = data.library.find(item => sameTrack(item.track, track));
        if (entry) { entry.liked = !entry.liked; if (entry.liked) entry.disliked = false; }
        else data.library.push({ track, liked: true, disliked: false, plays: 0, skips: 0, shared: data.settings.shareByDefault, addedAt: Date.now() });
        await dependencies.save({ library: data.library });
        return;
      }
      if (cmd !== "toggle") return;
      if (!data.player.queue.length || data.player.queueIndex < 0) return this.play(data.player.source === "friend" ? "mix" : data.player.source);
      if ((output === "overlay" || output === "embed" && embed.available) && completedGeneration !== generation) {
        const wasPlaying = hiddenOverlay ? wantsPlay : playback.playing;
        const allowHidden = hiddenOverlay?.waiting === false;
        cancelVisibilityWait();
        wantsPlay = !wasPlaying;
        awaitingPlayback = wantsPlay;
        if (output === "overlay" && wantsPlay) ++overlayPlayRequest;
        await sendCommand(wantsPlay ? "play" : "pause", undefined, allowHidden);
        if (wantsPlay && output === "overlay" && overlay.tabId !== undefined && overlay.hidden(overlay.tabId)) {
          return waitForVisibleOverlay(overlay.tabId, Date.now());
        }
        return persistSession();
      }
      if (completedGeneration === generation) return navigate();
      if (tabId === undefined || !ports.has(tabId)) return navigate({ position: playback.position });
      wantsPlay = !playback.playing;
      awaitingPlayback = wantsPlay;
      await sendCommand(wantsPlay ? "play" : "pause");
      await persistSession();
    },
    async adjustVolume(direction: 1 | -1) {
      const { settings } = await dependencies.getData();
      const volume = Math.max(0, Math.min(100, settings.volume + direction * VOLUME_STEP));
      await updateAudio(settings, { volume, muted: settings.muted });
    },
    async handleYoutube(id: number, message: YoutubeMessage, sourcePort?: chrome.runtime.Port) {
      if (sourcePort && ports.get(id) !== sourcePort) return;
      if (message.type === "yt-state") metadata.set(id, message);
      if (output !== "tab" || id !== tabId) return;
      const data = await dependencies.getData();
      const track = data.player.queue[data.player.queueIndex];
      if (!track) return;
      if (message.type === "yt-resolved") {
        if (resolvingTrackId !== track.id || !/^[\w-]{11}$/.test(message.videoId)) return;
        clearTimeout(resolveTimer);
        resolvingTrackId = undefined;
        const resolved = (item: Track) => ({ ...item, youtubeId: message.videoId, id: `yt:${message.videoId}` });
        const library = data.library.map(entry => sameTrack(entry.track, track) ? { ...entry, track: resolved(entry.track) } : entry);
        const queue = data.player.queue.map(item => sameTrack(item, track) ? resolved(item) : item);
        await dependencies.save({ library, player: { ...data.player, queue } });
        await navigate();
        return;
      }
      if (message.type === "yt-blocked") {
        playback.needsGesture = true;
        playback.playing = false;
        awaitingPlayback = false;
        wantsPlay = false;
        const tab = await chrome.tabs.update(id, { active: true });
        if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
        return persistSession();
      }
      await handlePlayback(message, track, id);
    },
    async tabRemoved(id: number) {
      ports.delete(id); metadata.delete(id);
      if (id === overlay.tabId) await this.overlayClose(id);
      if (id !== tabId) return;
      clearTimeout(resolveTimer); tabId = undefined; resolvingTrackId = undefined;
      pendingSeek = undefined;
      playbackVideoId = undefined;
      resolveDeadline = 0;
      playback.playing = false; playback.needsGesture = false;
      wantsPlay = false;
      awaitingPlayback = false;
      await persistSession();
    },
    async tabUpdated(id: number, url: string) {
      if (id !== tabId) return;
      try {
        const hostname = new URL(url).hostname;
        if (hostname === "youtube.com" || hostname.endsWith(".youtube.com")) return;
      } catch { /* Invalid URLs cannot host the YouTube player. */ }
      await this.tabRemoved(id);
    },
    async reset() {
      cancelVisibilityWait();
      clearTimeout(resolveTimer);
      ++generation;
      pendingSeek = undefined;
      await sendCommand("pause");
      await embed.stop(generation);
      await overlay.clear(generation);
      tabId = undefined;
      resolvingTrackId = undefined;
      playbackVideoId = undefined;
      resolveDeadline = 0;
      wantsPlay = false;
      awaitingPlayback = false;
      playback = { playing: false, position: 0, duration: 0, needsGesture: false };
      await persistSession();
    },
    async view(options: { peers: Record<string, PeerState>; onlinePeerIds: ReadonlySet<string>; network: PlayerView["network"]; overlayEnabled?: boolean }) {
      const data = await dependencies.getData();
      if (options.overlayEnabled !== undefined) data.settings = { ...data.settings, overlayEnabled: options.overlayEnabled };
      return { ...createPlayerView(data, playback, options.peers, options.onlinePeerIds, options.network), output, panelOpen: embed.available };
    },
  };
}
