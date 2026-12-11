import type { LibraryEntry, PeerState, Recommendation, Track } from "../core/types";
import { trackKeys } from "../core/recommender";
import { decideSync } from "../core/listen-together";
import type { ListenAction } from "../core/listen-together";
import type { ListenPlaybackReport } from "../shared/listen";
import type { PlaySource, PlayerCommand, PlayerView, QueueRequest, QueueResult, YoutubeCommand, YoutubeInbound, YoutubeState } from "../shared/messages";
import type { PlaylistStore } from "../shared/playlists";
import type { LocalData, PlayerState, Settings } from "../shared/storage";
import { isVolume, VOLUME_STEP } from "../shared/volume";
import type { EmbedEvent } from "../shared/yt-embed";
import { createEmbedOutput } from "./embed-output";
import { createTabStart, type PlaybackOrigin } from "./tab-start";
import { playlistSourceId, selectQueueIndex, shufflePlaylist } from "./playlist-playback";
import type { LocalAudioEvent, LocalAudioRequest } from "../shared/local-audio";
import type { GlobalAiOffer } from "../shared/global-ai";
import { createPreviewPlayer } from "./preview-player";
import { appendRadioTracks, limitQueue, MAX_QUEUE_TRACKS, mutateQueue, shuffleQueue } from "./player-queue";
import { canStartRadio, pickRadioTracks } from "../core/radio";
import type { RadioSeed } from "../core/radio";
import { activeRadio, addRadioHistory, parseRadioSeed, radioCandidates, radioHistoryKeys, RADIO_REFILL_COUNT, RADIO_REFILL_THRESHOLD } from "./radio";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import { moodPresetFromSource, resolveMoodPreset } from "../shared/mood-presets";
import { localizedError, localizedMessage as t } from "../shared/localized-message";
import { radioName } from "../shared/radio";
import { parseYouTubeUrl } from "../shared/youtube";
import { defaultShared } from "./library-sharing";

export type QueueSource = PlaySource;
type SavedQueueData = {
  aiSongs?: LocalData["aiSongs"];
  mixes?: readonly { id: string; name: string; trackKeys: readonly string[] }[];
  mixTracks?: Record<string, { tracks: Record<string, Track> }>;
  playlists?: PlaylistStore;
  smartPlaylistsV1?: LocalData["smartPlaylistsV1"];
};
type AudioSettings = Pick<Settings, "volume" | "muted">;
export type PlayerData = Pick<LocalData, "library" | "recommendations" | "player" | "settings"> & SavedQueueData
  & Partial<Pick<LocalData, "radio" | "consent" | "friendState">>;
export type YoutubeMessage = YoutubeInbound;
export type { YoutubeState } from "../shared/messages";

function sameTrack(a: Track, b: Track): boolean {
  if (a.localAudioId || b.localAudioId) return !!a.localAudioId && a.localAudioId === b.localAudioId;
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

export function buildQueue(source: QueueSource, library: readonly LibraryEntry[], recommendations: readonly Recommendation[], saved: SavedQueueData = {},
  random: () => number = Math.random): Track[] {
  if (source.startsWith("mood:")) {
    const preset = moodPresetFromSource(source);
    return preset ? resolveMoodPreset(preset, library, random) : [];
  }
  if (source.startsWith("smart-playlist:")) {
    const id = source.slice("smart-playlist:".length);
    const items = saved.smartPlaylistsV1?.items;
    return items && Object.hasOwn(items, id) ? resolveSmartPlaylist(items[id], library) : [];
  }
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

export interface PlaybackStatus { playing: boolean; position: number; duration: number; needsGesture: boolean; unresolvedTrackId?: string }
export function createPlayerView(data: PlayerData, playback: PlaybackStatus, peers: Record<string, PeerState>, onlinePeerIds: ReadonlySet<string>, network: PlayerView["network"]): PlayerView {
  const track = data.player.queue[data.player.queueIndex];
  const likedBy = track ? Object.values(peers).filter(peer => peer.tracks.some(item => item.rating >= 0.8 && sameTrack(item.track, track))).length : 0;
  const playlistId = playlistSourceId(data.player.source);
  const smartId = data.player.source.startsWith("smart-playlist:") ? data.player.source.slice("smart-playlist:".length) : undefined;
  const playlist = playlistId === undefined ? smartId && data.smartPlaylistsV1?.items[smartId] : savedPlaylist(data, playlistId);
  const radio = activeRadio(data);
  const mood = moodPresetFromSource(data.player.source);
  return {
    current: track ? { track, liked: data.library.some(entry => entry.liked && sameTrack(entry.track, track)), likedBy } : undefined,
    playing: playback.playing,
    position: playback.position,
    duration: playback.duration,
    needsGesture: playback.needsGesture,
    videoLookupFailed: !!track && !track.youtubeId && track.id === playback.unresolvedTrackId,
    volume: data.settings.volume,
    muted: data.settings.muted,
    queueIndex: data.player.queueIndex,
    queueLength: data.player.queue.length,
    repeat: data.settings.repeat ?? "off",
    shuffled: data.settings.shuffled === true,
    sourceName: radio ? radioName(radio.seed) : playlist ? (playlist.name || t("playlistPickerUntitled")) : mood ? t(mood.nameKey)
      : data.player.source.startsWith("mix:") ? data.mixes?.find(mix => mix.id === data.player.source.slice(4))?.name : undefined,
    ...(playlist || mood ? { playlistSource: true } : {}),
    ...(radio ? { radio: { seed: radio.seed, startedAt: radio.startedAt } } : {}),
    nearbyPeers: Object.values(peers).filter(peer => peer.nearby && onlinePeerIds.has(peer.id)).length,
    onlinePeers: onlinePeerIds.size,
    network,
    overlayEnabled: data.settings.overlayEnabled,
    showDeveloperInfo: data.settings.showDeveloperInfo === true,
  };
}

export interface PlayerDependencies {
  getData(): Promise<PlayerData>;
  save(patch: Partial<Pick<PlayerData, "library" | "player" | "settings" | "radio">>): Promise<void>;
  changed(): void;
  runSerialized?(task: () => Promise<void>): void;
  ensureOffscreen?(): Promise<void>;
  onEnded?(): Promise<boolean>;
  findReusableTab?(origin: PlaybackOrigin | undefined, allowRemote: boolean): number | undefined;
  onTabAdopted?(id: number): Promise<void>;
  /** Set while another listener's host controls playback. */
  following?(): { playing: boolean } | undefined;
  /** The track that host is playing and its current position. */
  followTarget?(): { track: Track; positionMs: number } | undefined;
  /** Asks that host for a change; undefined unless the host allows it. */
  propose?(): ((action: ListenAction) => Promise<void>) | undefined;
  /** Called once each time a library play count increases. Must not throw or block playback. */
  playCounted?(track: Track): void;
  /** Random numbers for picking a mood preset's tracks anew on each play. Defaults to Math.random. */
  random?(): number;
}

const MAX_RECEIVED_KEYS = 2_000;

export function createPlayerController(initialDependencies: PlayerDependencies) {
  let queueRevision = crypto.randomUUID();
  let queueSnapshot: string | undefined;
  const snapshot = (player: PlayerData["player"]) => JSON.stringify(player);
  // Whether radio state may be stored; unknown counts as stored until the data is read.
  let radioStored = true;
  const dependencies: PlayerDependencies = {
    ...initialDependencies,
    async getData() {
      const data = await initialDependencies.getData();
      const current = snapshot(data.player);
      if (queueSnapshot !== undefined && queueSnapshot !== current) queueRevision = crypto.randomUUID();
      queueSnapshot = current;
      radioStored = data.radio !== undefined;
      return data;
    },
    async save(patch) {
      // Replacing the player with anything but a radio ends the radio and drops the last end notice.
      if (patch.player && patch.player.source !== "radio" && !Object.hasOwn(patch, "radio")) {
        radioEnded = undefined;
        if (radioStored) patch = { ...patch, radio: undefined };
      }
      await initialDependencies.save(patch);
      if (Object.hasOwn(patch, "radio")) radioStored = patch.radio !== undefined;
      if (patch.player) {
        queueRevision = crypto.randomUUID();
        queueSnapshot = snapshot(patch.player);
      }
    },
  };
  let tabId: number | undefined;
  let adoptedTab = false;
  let playback: PlaybackStatus = { playing: false, position: 0, duration: 0, needsGesture: false };
  let playbackVideoId: string | undefined;
  let departureTimer: ReturnType<typeof setTimeout> | undefined;
  const ports = new Map<number, chrome.runtime.Port>();
  const metadata = new Map<number, YoutubeState>();
  let generation = 0;
  let completedGeneration = -1;
  let wantsPlay = false;
  let loadedTrack = false;
  let awaitingPlayback = false;
  let pendingSeek: number | undefined;
  let radioEnded: PlayerView["radioEnded"];
  let radioQueue: Promise<unknown> = Promise.resolve();
  // When playback.position was last true; unknown (0) after a worker restart.
  let positionAt = 0;
  function assertUnlocked() {
    if (dependencies.following?.()) throw localizedError("listenHostOnly");
  }
  /** Undefined when playback is controlled here. Throws when the host does not take proposals. */
  function proposer() {
    const propose = dependencies.following?.() && dependencies.propose?.();
    if (!propose) assertUnlocked();
    return propose;
  }
  const embed = createEmbedOutput();
  const preview = createPreviewPlayer(dependencies.changed);
  let output: "embed" | "tab" | "local" = "tab";
  let embedFailedVideo: string | undefined;
  let firstTabPlay = false;
  let tabOrigin: PlaybackOrigin | undefined;
  const replacements = new Map<number, number>();
  function currentTabId(id: number): number {
    return replacements.has(id) ? currentTabId(replacements.get(id)!) : id;
  }
  const tabStart = createTabStart(dependencies.runSerialized,
    () => postTab({ type: "yt-cmd", cmd: "play" }),
    async () => {
      playback.needsGesture = true;
      playback.playing = false;
      awaitingPlayback = false;
      wantsPlay = false;
      await persistSession();
    }, persistSession);

  function preparingTab(): boolean {
    return output === "tab" && awaitingPlayback && !playback.playing
      && !playback.needsGesture && tabStart.pending;
  }

  async function persistSession() {
    await chrome.storage.session.set({ playerOutput: output, playerTabId: tabId ?? null, playerTabAdopted: adoptedTab, playerTabOrigin: tabOrigin ?? null, playerFirstTabPlay: firstTabPlay, playerTabStart: tabStart.saved, playback, playbackVideoId: playbackVideoId ?? null, resolvingTrackId: null, playerWantsPlay: wantsPlay, playerGeneration: generation, playerCompletedGeneration: completedGeneration });
    dependencies.changed();
  }
  // A watch URL identifies the actual output, even if library enrichment has
  // since changed the current track's canonical YouTube ID.
  function unexpectedVideo(url: string): boolean {
    const videoId = parseYouTubeUrl(url);
    return videoId !== undefined && videoId !== playbackVideoId;
  }
  function isYoutubeUrl(url: string): boolean {
    try {
      const hostname = new URL(url).hostname;
      return hostname === "youtube.com" || hostname.endsWith(".youtube.com");
    } catch { return false; }
  }
  function isReusableYoutubeUrl(url: string | undefined): boolean {
    return url !== undefined && URL.canParse(url) && new URL(url).origin === "https://www.youtube.com";
  }
  function disconnectTabPort(id: number) {
    const port = ports.get(id);
    ports.delete(id);
    metadata.delete(id);
    try { port?.disconnect?.(); } catch { /* Port already gone. */ }
  }
  function clearDeparture() {
    clearTimeout(departureTimer);
    departureTimer = undefined;
  }
  async function releaseTab(id: number, removed = false) {
    if (id !== tabId) return;
    clearDeparture();
    // Invalidate the ownership before disconnecting; a stale port must not
    // change playback state, advance the queue, or receive more commands.
    const port = ports.get(id);
    ports.delete(id);
    metadata.delete(id);
    tabId = undefined;
    adoptedTab = false;
    if (!removed) {
      try { port?.postMessage({ type: "yt-observe", active: false }); } catch { /* Port already gone. */ }
      try { port?.disconnect?.(); } catch { /* Port already gone. */ }
    }
    tabStart.cancel();
    tabOrigin = undefined;
    firstTabPlay = false;
    if (!removed) ++generation;
    pendingSeek = undefined;
    playbackVideoId = undefined;
    loadedTrack = false;
    playback.playing = false;
    playback.needsGesture = false;
    wantsPlay = false;
    awaitingPlayback = false;
    await persistSession();
    // A page snapshot may have been rejected while this tab was still owned.
    // Ask the ordinary Media Session observer to publish again immediately.
    if (!removed) void chrome.tabs.sendMessage?.(id, { type: "np-refresh" }, { frameId: 0 }).catch(() => {});
  }
  async function actualTabUrl(id: number, fallback: string): Promise<string> {
    const tab = await chrome.tabs.get(id).catch(() => undefined);
    return tab?.pendingUrl ?? tab?.url ?? fallback;
  }
  async function settleDeparture() {
    if (departureTimer === undefined || tabId === undefined) return;
    const id = tabId;
    clearDeparture();
    const url = await actualTabUrl(id, "");
    if (!isYoutubeUrl(url) || unexpectedVideo(url)) await releaseTab(id);
    else await reapplyTabAudio(id);
  }
  // A page that connected while the departure was pending never received TC audio.
  async function reapplyTabAudio(id: number) {
    if (output !== "tab" || tabId !== id) return;
    const { settings } = await dependencies.getData();
    if (output === "tab" && tabId === id && departureTimer === undefined) applyTabAudio(settings);
  }
  function postTab(message: YoutubeCommand) {
    if (tabId === undefined) return;
    const port = ports.get(tabId);
    if (!port) return;
    try { port.postMessage(message); }
    catch { ports.delete(tabId); }
  }
  async function localCommand(message: LocalAudioRequest) {
    let result = await chrome.runtime.sendMessage(message).catch(() => undefined);
    if (result?.ok !== true && message.cmd !== "load" && message.cmd !== "stop") {
      await dependencies.ensureOffscreen?.();
      const data = await dependencies.getData();
      const track = data.player.queue[data.player.queueIndex];
      if (track?.localAudioId) {
        result = await chrome.runtime.sendMessage({ target: "offscreen", type: "local-audio", generation,
          cmd: "load", id: track.localAudioId, position: playback.position, playing: wantsPlay,
          volume: data.settings.volume, muted: data.settings.muted } satisfies LocalAudioRequest);
        if (result?.ok === true) result = await chrome.runtime.sendMessage(message);
      }
    }
    if (result?.ok !== true) throw localizedError("playerCouldNotPlayLocalAudio");
  }
  async function sendCommand(cmd: "play" | "pause" | "seek", value?: number) {
    if (output === "local") { await localCommand({ target: "offscreen", type: "local-audio", generation, cmd, value }); return; }
    if (output === "embed") { if (embed.available) embed.command(generation, cmd, value); return; }
    postTab({ type: "yt-cmd", cmd, value });
  }
  function applyTabAudio({ volume, muted }: AudioSettings) {
    postTab({ type: "yt-cmd", cmd: "audio", volume, muted });
  }
  async function updateAudio(previous: Settings, next: AudioSettings) {
    const volumeChanged = next.volume !== previous.volume;
    const muteChanged = next.muted !== previous.muted;
    if (!volumeChanged && !muteChanged) return;
    await dependencies.save({ settings: { ...previous, volume: next.volume, muted: next.muted } });
    if (preview.current) {
      if (volumeChanged) await preview.audio("volume", next.volume);
      if (muteChanged) await preview.audio("mute", Number(next.muted));
    }
    if (output === "tab") { applyTabAudio(next); return; }
    if (output === "local") {
      if (volumeChanged) await localCommand({ target: "offscreen", type: "local-audio", generation, cmd: "volume", value: next.volume });
      if (muteChanged) await localCommand({ target: "offscreen", type: "local-audio", generation, cmd: "mute", value: Number(next.muted) });
      return;
    }
    if (!embed.available) return;
    if (volumeChanged) embed.command(generation, "volume", next.volume);
    if (muteChanged) embed.command(generation, "mute", Number(next.muted));
  }
  async function stopTab() {
    await settleDeparture();
    if (tabId === undefined) return;
    clearDeparture();
    await tabStart.finish();
    const previousId = tabId;
    if (adoptedTab) {
      // Adoption grants playback control, not permission to close the user's tab.
      const tab = await chrome.tabs.get(previousId).catch(() => undefined);
      if (tab && isReusableYoutubeUrl(tab.pendingUrl ?? tab.url)) {
        postTab({ type: "yt-cmd", cmd: "pause" });
        const result = await chrome.scripting?.executeScript({ target: { tabId: previousId }, func: () => {
          if (location.origin !== "https://www.youtube.com") return true;
          const media = [...document.querySelectorAll<HTMLMediaElement>("video, audio")];
          media.forEach(element => element.pause());
          return media.every(element => element.paused);
        } }).catch(() => undefined);
        if (!result?.some(frame => frame.result === true) && await chrome.tabs.get(previousId).catch(() => undefined)) {
          throw localizedError("playerCouldNotConfirmThatPlaybackInTheYouTube");
        }
      }
      postTab({ type: "yt-observe", active: false });
      disconnectTabPort(previousId);
      tabId = undefined;
      adoptedTab = false;
      firstTabPlay = false;
      void chrome.tabs.sendMessage?.(previousId, { type: "np-refresh" }, { frameId: 0 }).catch(() => {});
      return;
    }
    // Closing the owned tab unloads its media even if its content port is gone.
    try { await chrome.tabs.remove(previousId); }
    catch {
      // Missing tabs are already stopped. Any other failure must not start a second output.
      if (await chrome.tabs.get(previousId).catch(() => undefined)) {
        throw localizedError("playerCouldNotConfirmThatPlaybackInTheYouTube");
      }
    }
    const port = ports.get(previousId);
    ports.delete(previousId);
    metadata.delete(previousId);
    port?.disconnect?.();
    tabId = undefined;
    adoptedTab = false;
  }
  async function stopQueuePlayback() {
    await settleDeparture();
    await tabStart.finish();
    const token = generation + 1;
    await embed.stop(token);
    await stopTab();
    if (output === "local") {
      try { await localCommand({ target: "offscreen", type: "local-audio", generation: token, cmd: "stop" }); }
      catch (error) {
        const contexts = await chrome.runtime.getContexts?.({ contextTypes: ["OFFSCREEN_DOCUMENT"],
          documentUrls: [chrome.runtime.getURL("offscreen.html")] });
        if (contexts?.length !== 0) throw error;
      }
    }
    generation = token;
    pendingSeek = undefined;
    playbackVideoId = undefined;
    wantsPlay = false;
    awaitingPlayback = false;
    loadedTrack = false;
    playback = { playing: false, position: 0, duration: 0, needsGesture: false };
  }
  async function stopEmptyQueue(player?: PlayerState) {
    await stopQueuePlayback();
    try { if (player) await dependencies.save({ player }); }
    finally { await persistSession(); }
  }
  async function navigate(options: { position?: number; playing?: boolean; forceTab?: boolean; origin?: PlaybackOrigin; afterEnd?: boolean } = {}) {
    // Settle user departures before selecting a represented page to adopt.
    // A genuine ended event, however, owns the queue's next navigation.
    if (!options.afterEnd) await settleDeparture();
    clearDeparture();
    // Capture whether a remote page was represented before the new request
    // changes playback/preparing state.
    let allowRemotePage = !playback.playing && !preparingTab() && !preview.current;
    await preview.stop();
    const requestedAt = Date.now();
    await tabStart.finish();
    if (options.origin) tabOrigin = options.origin;
    const data = await dependencies.getData();
    const track = data.player.queue[data.player.queueIndex];
    if (!track) return stopEmptyQueue();
    const keepCompletion = options.playing === false && completedGeneration === generation;
    const token = ++generation;
    if (keepCompletion) completedGeneration = token;
    pendingSeek = undefined;
    if (tabId !== undefined) disconnectTabPort(tabId);
    loadedTrack = true;
    playbackVideoId = track.youtubeId;
    playback = { playing: false, position: options.position ?? 0, duration: track.durationSec ?? 0, needsGesture: false };
    wantsPlay = options.playing !== false;
    awaitingPlayback = wantsPlay;
    if (output === "local" && (track.localAudioId || track.youtubeId)) {
      await localCommand({ target: "offscreen", type: "local-audio", generation: token, cmd: "stop" }).catch(() => {});
    }
    if (track.localAudioId) {
      await embed.stop(token);
      await stopTab();
      await dependencies.ensureOffscreen?.();
      const { settings } = await dependencies.getData();
      if (token !== generation) return;
      output = "local";
      try {
        await localCommand({ target: "offscreen", type: "local-audio", generation: token, cmd: "load", id: track.localAudioId,
          position: playback.position, playing: wantsPlay, volume: settings.volume, muted: settings.muted });
      } catch (error) {
        wantsPlay = false;
        awaitingPlayback = false;
        await persistSession();
        throw error;
      }
      await persistSession();
      return;
    }
    if (!track.youtubeId) {
      await stopQueuePlayback();
      playback = { ...playback, duration: track.durationSec ?? 0, unresolvedTrackId: track.id };
      await persistSession();
      return;
    }
    if (embed.available && track.youtubeId !== embedFailedVideo && !options.forceTab) {
      await stopTab();
      const { settings } = await dependencies.getData();
      if (token !== generation) return;
      output = "embed";
      embed.load(token, track.youtubeId, playback.position, wantsPlay, settings.volume, settings.muted);
      await persistSession();
      return;
    }
    try {
      await embed.stop(token);
      output = "tab";
      if (options.position) pendingSeek = options.position;
      const url = `https://www.youtube.com/watch?v=${encodeURIComponent(track.youtubeId)}`;
      const updateProperties = { url, ...(!adoptedTab ? { pinned: true } : {}) };
      if (tabId !== undefined) {
        try { await chrome.tabs.update(tabId, updateProperties); }
        catch (error) {
          const replacedId = currentTabId(tabId);
          if (replacedId !== tabId) {
            tabId = replacedId;
            await chrome.tabs.update(tabId, updateProperties);
          } else {
            const existing = await chrome.tabs.get(tabId).catch(() => undefined);
            if (existing) throw error;
            tabId = undefined;
            adoptedTab = false;
            allowRemotePage = true;
          }
        }
      }
      let adoptedId: number | undefined;
      if (tabId === undefined) {
        if (!tabOrigin && chrome.tabs.query) {
          const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          if (active?.id !== undefined) tabOrigin = { id: active.id, windowId: active.windowId };
        }
        // The background supplies exactly the page currently represented in
        // the UI, not an arbitrary YouTube tab. Recheck its current/pending URL.
        const candidate = dependencies.findReusableTab?.(tabOrigin, allowRemotePage);
        if (candidate !== undefined) {
          const tab = await chrome.tabs.get(candidate).catch(() => undefined);
          if (tab && isReusableYoutubeUrl(tab.pendingUrl ?? tab.url)) {
            try {
              await chrome.tabs.update(candidate, { url });
              // Do not consume telemetry from the previous video/document.
              disconnectTabPort(candidate);
              tabId = adoptedId = candidate;
              adoptedTab = true;
              firstTabPlay = false;
            } catch (error) {
              if (await chrome.tabs.get(candidate).catch(() => undefined)) throw error;
              // The source closed between validation and navigation.
            }
          }
        }
      }
      if (tabId === undefined) {
        const windowId = tabOrigin?.windowId;
        tabId = (await chrome.tabs.create({ url, active: false, pinned: true, ...(windowId === undefined ? {} : { windowId }) })).id;
        adoptedTab = false;
        firstTabPlay = true;
      }
      if (tabId === undefined) throw localizedError("playerCouldNotOpenTheYouTubeTab");
      if (wantsPlay) {
        const first = firstTabPlay;
        firstTabPlay = false;
        await tabStart.start(tabId, tabOrigin, first, requestedAt);
      }
      if (token !== generation) return;
      await persistSession();
      if (adoptedId !== undefined) await dependencies.onTabAdopted?.(adoptedId);
    } catch (error) {
      if (token === generation) {
        // A failed tab operation must not leave start() thinking playback is still requested.
        wantsPlay = false;
        awaitingPlayback = false;
        loadedTrack = false;
        await tabStart.finish();
        await persistSession();
      }
      throw error;
    }
  }
  /** Runs radio queue work one at a time, so overlapping ended/next calls refill only once. */
  function serializeRadio<T>(task: () => Promise<T>): Promise<T> {
    const result = radioQueue.then(task);
    radioQueue = result.catch(() => {});
    return result;
  }
  async function refillRadioNow(): Promise<number> {
    if (dependencies.following?.()) return 0;
    const data = await dependencies.getData();
    const radio = activeRadio(data);
    const { player } = data;
    if (!radio || player.queue.length - 1 - player.queueIndex > RADIO_REFILL_THRESHOLD) return 0;
    const current = player.queue[player.queueIndex];
    // Tracks still waiting in the queue count as newest history, so a refill does not repeat them.
    const upcoming = player.queue.slice(Math.max(0, player.queueIndex)).map(track => radioHistoryKeys(track, data.library));
    const { tracks } = pickRadioTracks({ seed: radio.seed, ...radioCandidates(data, radio.seed), history: [...radio.history, ...upcoming],
      queueTail: player.queue.slice(-3), current, count: RADIO_REFILL_COUNT, random: Math.random });
    if (!tracks.length) return 0;
    let next = appendRadioTracks(player, tracks);
    if (data.settings.shuffled && !next.queueOrder) next = { ...next, queueOrder: next.queue.map((_, index) => index) };
    await dependencies.save({ player: next });
    return tracks.length;
  }
  function radioRefillFailed(): number {
    console.warn("Could not refill the TC Jukebox radio.");
    return 0;
  }
  /** Adds radio tracks when two or fewer remain after the current one. */
  function refillRadio(): Promise<number> {
    return serializeRadio(refillRadioNow);
  }
  /** Call right after a queue position is saved: records the started track and refills the radio. */
  function radioTrackStarted(): Promise<number> {
    return serializeRadio(async () => {
      const data = await dependencies.getData();
      const radio = activeRadio(data);
      const track = data.player.queue[data.player.queueIndex];
      if (!radio || !track) return 0;
      const history = addRadioHistory(radio.history, radioHistoryKeys(track, data.library));
      if (history) await dependencies.save({ radio: { ...radio, history } });
      return refillRadioNow();
    });
  }
  /** Tracks received through listen together in this session (host tracks and accepted proposals), by identity key. */
  const receivedKeys = new Set<string>();
  function markReceived(track: Track) {
    if (track.localAudioId) return;
    for (const key of trackKeys(track)) {
      receivedKeys.delete(key);
      receivedKeys.add(key);
    }
    while (receivedKeys.size > MAX_RECEIVED_KEYS) receivedKeys.delete(receivedKeys.values().next().value!);
  }
  /** `shared` for a track newly added by playback or a like: received tracks are never shared by default. */
  function newEntryShared(track: Track, data: PlayerData): boolean {
    if (dependencies.following?.() && data.player.source === "friend") return false;
    if (trackKeys(track).some(key => receivedKeys.has(key))) return false;
    return defaultShared(track, data);
  }
  async function record(completed: boolean) {
    if (preview.current) return;
    const data = await dependencies.getData();
    const track = data.player.queue[data.player.queueIndex];
    if (!track) return;
    const existing = data.library.find(entry => sameTrack(entry.track, track));
    if (existing) {
      if (completed) { existing.plays++; existing.lastPlayedAt = Date.now(); }
      else if (isSkip(playback.position, playback.duration)) existing.skips++;
      else return;
    } else if (completed) {
      data.library.push({ track, liked: false, disliked: false, shared: newEntryShared(track, data), plays: 1, skips: 0, addedAt: Date.now(), lastPlayedAt: Date.now() });
    } else return;
    await dependencies.save({ library: data.library });
    // Every play count increase is also one listening log entry; the log never affects playback.
    if (completed) {
      try { dependencies.playCounted?.(existing?.track ?? track); } catch { /* The log is best effort. */ }
    }
  }
  async function next(countSkip = true) {
    if (countSkip) await record(false);
    // Refill before choosing the next track, so a radio does not stop at the end of its queue.
    // A failed refill counts as no tracks; it must not stop the queue from advancing.
    await refillRadio().catch(radioRefillFailed);
    const data = await dependencies.getData();
    if (!data.player.queue.length) return stopEmptyQueue();
    const radio = activeRadio(data);
    // A radio never wraps around for repeat "all"; the setting itself is left unchanged.
    const nextIndex = data.player.queueIndex + 1 >= data.player.queue.length && data.settings.repeat === "all" && !radio
      ? 0 : data.player.queueIndex + 1;
    if (nextIndex >= data.player.queue.length) {
      const remaining = data.player.playlistRetained && selectQueueIndex(data.player, nextIndex);
      if (remaining && !remaining.queue.length) return stopEmptyQueue({ ...remaining, queueIndex: -1 });
      await tabStart.finish();
      playback.playing = false;
      playback.needsGesture = false;
      wantsPlay = false;
      awaitingPlayback = false;
      await sendCommand("pause");
      if (remaining) {
        await dependencies.save({ player: { ...remaining, queueIndex: -1 } });
        playback = { playing: false, position: 0, duration: 0, needsGesture: false };
      }
      if (radio) {
        // No track could be picked: stop as usual and end the radio, keeping the queue.
        radioEnded = { reason: "exhausted", at: Date.now() };
        await dependencies.save({ player: { ...(await dependencies.getData()).player, source: "mix" }, radio: undefined });
      }
      await persistSession();
      return;
    }
    await dependencies.save({ player: selectQueueIndex(data.player, nextIndex) });
    await radioTrackStarted().catch(radioRefillFailed);
    await navigate({ afterEnd: !countSkip && completedGeneration === generation });
  }
  async function ended() {
    if (completedGeneration === generation) return;
    await record(true);
    completedGeneration = generation;
    if (await dependencies.onEnded?.()) return;
    const data = await dependencies.getData();
    if (data.settings.repeat === "one") return navigate({ afterEnd: true });
    await next(false);
  }
  async function handlePlayback(message: YoutubeState | Extract<YoutubeInbound, { type: "yt-ended" }>, track: Track, id?: number) {
    if (message.videoId !== (playbackVideoId ?? track.youtubeId)) return;
    const playing = message.type === "yt-state" && !message.paused && !message.ended && message.playing !== false;
    if (playing && output === "tab") await tabStart.finish();
    if (message.ad || (message.type === "yt-ended" && (id !== undefined && metadata.get(id)?.ad))) return;
    if (message.type === "yt-ended") {
      return ended();
    }
    if (message.type !== "yt-state") return;
    // 完走後に YouTube 側の再生ボタンなどで同じ曲を頭から聴き直したら、新しい再生として次の完走を数える
    if (completedGeneration === generation && playing
      && Number.isFinite(message.duration) && message.duration > 0 && message.currentTime < message.duration - 1.5) {
      completedGeneration = -1;
    }
    if (pendingSeek !== undefined && Number.isFinite(message.duration) && message.duration > 0 && (output === "embed" ? embed.available : id !== undefined && ports.has(id))) {
      await sendCommand("seek", Math.min(pendingSeek, message.duration));
      pendingSeek = undefined;
    }
    playback = { playing, position: Number.isFinite(message.currentTime) ? Math.max(0, message.currentTime) : 0, duration: Number.isFinite(message.duration) ? Math.max(0, message.duration) : 0, needsGesture: !playing && playback.needsGesture };
    positionAt = Date.now();
    if (playing || message.ended) awaitingPlayback = false;
    if (!awaitingPlayback) wantsPlay = playing;
    else if (output === "tab" && message.paused) await sendCommand("play");
    await persistSession();
  }
  return {
    get tabId() { return tabId; },
    get analysisTarget() {
      return preview.current ? { output: "local" as const, playing: preview.current.state.playing } : { output, tabId, playing: playback.playing };
    },
    get panelAvailable() { return embed.available; },
    preview,
    async prepareGlobalPreview(offer: GlobalAiOffer) {
      assertUnlocked();
      if (preview.current?.state.loading) throw localizedError("playerFetchingPreviewAudio");
      await preview.stop();
      const keepCompletion = completedGeneration === generation;
      const token = ++generation;
      if (keepCompletion) completedGeneration = token;
      await tabStart.finish();
      pendingSeek = undefined;
      wantsPlay = false;
      awaitingPlayback = false;
      playback = { ...playback, playing: false, needsGesture: false };
      if (output === "local") await localCommand({ target: "offscreen", type: "local-audio", generation: token, cmd: "stop" });
      await embed.stop(token);
      await stopTab();
      output = "tab";
      await persistSession();
      return preview.begin(offer);
    },
    panelStopped(port: chrome.runtime.Port, token: number) { embed.stopped(port, token); },
    panelDisconnected(port: chrome.runtime.Port) { embed.disconnected(port); },
    async panelReady(port: chrome.runtime.Port, deferPlayback = false) {
      if (embed.owns(port)) return;
      await embed.attach(port, generation);
      embedFailedVideo = undefined;
      if (preview.current) return;
      if (output === "local") { await persistSession(); return; }
      if (deferPlayback) return;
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
      if (output === "local") return;
      if (output === "tab") await stopTab();
      if (completedGeneration === generation) completedGeneration = generation + 1;
      ++generation;
      pendingSeek = undefined;
      playback.playing = false;
      playback.needsGesture = false;
      wantsPlay = false;
      awaitingPlayback = false;
      await persistSession();
    },
    async handleLocal(message: LocalAudioEvent) {
      if (output !== "local" || message.generation !== generation) return;
      const data = await dependencies.getData();
      if (data.player.queue[data.player.queueIndex]?.localAudioId !== message.id) return;
      if (message.event !== "state") {
        playback.playing = false;
        playback.needsGesture = message.event === "blocked";
        wantsPlay = false;
        awaitingPlayback = false;
        return persistSession();
      }
      playback = { playing: message.playing, position: Number.isFinite(message.position) ? Math.max(0, message.position) : 0,
        duration: Number.isFinite(message.duration) ? Math.max(0, message.duration) : 0, needsGesture: false };
      positionAt = Date.now();
      wantsPlay = message.playing;
      awaitingPlayback = false;
      if (message.ended && completedGeneration !== generation) {
        return ended();
      }
      await persistSession();
    },
    async handleEmbed(port: chrome.runtime.Port, token: number, event: EmbedEvent) {
      if (output !== "embed" || !embed.owns(port) || token !== generation) return;
      if (event.type === "volume") {
        // Older panels may still report native iframe volume. It is telemetry,
        // so restore the current settings without writing it back to storage.
        const { settings } = await dependencies.getData();
        if (token !== generation || output !== "embed" || !embed.owns(port)) return;
        if (event.volume !== settings.volume) embed.command(generation, "volume", settings.volume);
        if (event.muted !== settings.muted) embed.command(generation, "mute", Number(settings.muted));
        return;
      }
      if (event.type === "error") {
        embedFailedVideo = playbackVideoId;
        return navigate({ position: playback.position, playing: playback.playing || wantsPlay, forceTab: true });
      }
      if (event.type === "blocked") {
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
      const needsLink = currentMatches && current.id === playback.unresolvedTrackId;
      if ((tabId !== undefined || output === "embed") && currentMatches && current.youtubeId && current.youtubeId !== updated.youtubeId) {
        playbackVideoId ??= current.youtubeId;
        await persistSession();
      }
      const queue = player.queue.map((track) => matches(track) ? updated : track);
      await persist(queue.some((track, index) => track !== player.queue[index])
        ? { library, player: { ...player, queue } }
        : { library });
      if (needsLink && (updated.youtubeId || updated.localAudioId)) await navigate();
      else if (needsLink && updated.id !== current.id) {
        playback.unresolvedTrackId = updated.id;
        await persistSession();
      }
    },
    async initialize() {
      const data = await dependencies.getData();
      const limited = limitQueue(data.player);
      if (limited !== data.player) {
        data.player = limited;
        await dependencies.save({ player: limited });
      }
      const session = await chrome.storage.session.get(["playerOutput", "playerTabId", "playerTabAdopted", "playerTabOrigin", "playerFirstTabPlay", "playback", "playbackVideoId", "resolvingTrackId", "playerWantsPlay", "playerGeneration", "playerCompletedGeneration", "playerSleepTimer"]);
      const timer = session.playerSleepTimer as { deadline?: unknown } | undefined;
      const expired = typeof timer?.deadline === "number" && Number.isSafeInteger(timer.deadline) && timer.deadline > 0 && timer.deadline <= Date.now();
      if (typeof session.playerGeneration === "number" && Number.isSafeInteger(session.playerGeneration) && session.playerGeneration >= 0) generation = session.playerGeneration;
      if (typeof session.playerCompletedGeneration === "number" && Number.isSafeInteger(session.playerCompletedGeneration) && session.playerCompletedGeneration >= 0) completedGeneration = session.playerCompletedGeneration;
      let restoredUrl: string | undefined;
      if (typeof session.playerTabId === "number") {
        const restoredId = currentTabId(session.playerTabId);
        try {
          const tab = await chrome.tabs.get(restoredId);
          tabId = currentTabId(restoredId);
          restoredUrl = tab.pendingUrl ?? tab.url;
        }
        catch {
          const replacedId = currentTabId(restoredId);
          if (replacedId !== restoredId) {
            const tab = await chrome.tabs.get(replacedId).catch(() => undefined);
            if (tab) {
              tabId = replacedId;
              restoredUrl = tab.pendingUrl ?? tab.url;
            }
          }
        }
      }
      const savedOrigin = session.playerTabOrigin as Partial<PlaybackOrigin> | null | undefined;
      if (savedOrigin && typeof savedOrigin.id === "number" && Number.isSafeInteger(savedOrigin.id)) {
        tabOrigin = { id: currentTabId(savedOrigin.id), windowId: savedOrigin.windowId };
      }
      firstTabPlay = session.playerFirstTabPlay === true;
      if (session.playerOutput === "local") output = "local";
      if (session.playerOutput === "embed") {
        output = "embed";
        // A restored worker waits for the visible panel to reconnect before sending media commands.
        tabId = undefined;
      }
      // Older sessions only ever contained extension-created tabs.
      adoptedTab = tabId !== undefined && session.playerTabAdopted === true;
      if (adoptedTab) firstTabPlay = false;
      if (session.playback) {
        playback = session.playback as PlaybackStatus;
        if (tabId === undefined) playback = { ...playback, playing: false, needsGesture: false };
      }
      playbackVideoId = typeof session.playbackVideoId === "string" && /^[\w-]{11}$/.test(session.playbackVideoId)
        ? session.playbackVideoId : data.player.queue[data.player.queueIndex]?.youtubeId;
      if (expired) playback.playing = false;
      wantsPlay = !expired && tabId !== undefined && session.playerWantsPlay === true;
      loadedTrack = tabId !== undefined && playback.unresolvedTrackId === undefined;
      awaitingPlayback = wantsPlay;
      // onUpdated may have been missed while the worker was asleep. Do not
      // resume ownership (or start-time activation) on a different video.
      if (tabId !== undefined && restoredUrl !== undefined && (!isYoutubeUrl(restoredUrl) || unexpectedVideo(restoredUrl))) {
        await releaseTab(tabId);
      }
      await tabStart.initialize(tabId, currentTabId);
      const track = limited.queue[limited.queueIndex];
      if (typeof session.resolvingTrackId === "string" && track && !track.youtubeId && !track.localAudioId) {
        return navigate({ playing: false });
      }
      if (!data.player.queue.length && (tabId !== undefined || output === "local")) return stopEmptyQueue();
      if (output === "local") await navigate({ position: playback.position, playing: !expired && session.playerWantsPlay === true }).catch(() => {});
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
      if (output !== "tab" || id !== tabId || departureTimer !== undefined) return;
      const { settings } = await dependencies.getData();
      if (ports.get(id) !== port || id !== tabId) return;
      applyTabAudio(settings);
      postTab({ type: "yt-cmd", cmd: wantsPlay ? "play" : "pause" });
    },
    async play(source: QueueSource = "mix", index = 0, trackId?: string, shuffle?: boolean, origin?: PlaybackOrigin) {
      if (source.startsWith("mood:") && !moodPresetFromSource(source)) throw localizedError("moodPresetsNotFound");
      const propose = proposer();
      const data = await dependencies.getData();
      const fullQueue = buildQueue(source, data.library, data.recommendations, data, dependencies.random ?? Math.random);
      const requested = trackId ? fullQueue.findIndex(track => track.id === trackId) : index;
      const offset = Math.max(0, requested - MAX_QUEUE_TRACKS + 1);
      const queue = fullQueue.slice(offset, offset + MAX_QUEUE_TRACKS);
      if (!queue.length) throw localizedError("playerThereAreNoPlayableTracksAddTracksTo");
      const playlist = playlistSourceId(source) !== undefined || source.startsWith("smart-playlist:") || source.startsWith("mood:");
      if (playlist && (!Number.isInteger(index) || index < 0 || index >= queue.length
        || (trackId !== undefined && (typeof trackId !== "string" || !trackId || trackId.length > 200))
        || (shuffle !== undefined && typeof shuffle !== "boolean") || (shuffle && (trackId !== undefined || index !== 0)))) {
        throw localizedError("playerInvalidPlaylistPosition");
      }
      const playlistShuffled = playlist && shuffle === true;
      if (playlistShuffled) shufflePlaylist(queue);
      const found = trackId ? queue.findIndex(track => track.id === trackId) : index - offset;
      if (trackId && found < 0) throw localizedError("playerCouldNotFindTheTrackToPlay");
      const queueIndex = Math.max(0, Math.min(found, queue.length - 1));
      if (propose) return propose({ cmd: "track", track: queue[queueIndex] });
      const player = { queue, queueIndex, source, ...(playlistShuffled ? { playlistShuffled: true as const } : {}) };
      await dependencies.save({ player: data.settings.shuffled ? shuffleQueue(player, true) : player });
      await navigate({ origin });
    },
    async retryWithYouTubeLink(trackId: string, url: string, origin?: PlaybackOrigin) {
      if (dependencies.following?.()) return { ok: false as const, errorCode: "listenHostOnly" as const, error: t("listenHostOnly") };
      const data = await dependencies.getData();
      const track = data.player.queue[data.player.queueIndex];
      if (!track || track.id !== trackId || track.id !== playback.unresolvedTrackId
        || track.youtubeId || track.localAudioId || preview.current) {
        return { ok: false as const, errorCode: "playbackLinkTrackChanged" as const, error: t("playbackLinkTrackChanged") };
      }
      const youtubeId = typeof url === "string" ? parseYouTubeUrl(url) : undefined;
      if (!youtubeId) return { ok: false as const, errorCode: "playbackLinkInvalid" as const, error: t("playbackLinkInvalid") };
      const matches = (item: Track) => item.id === trackId && !item.youtubeId && !item.localAudioId;
      const library = data.library.map(entry => matches(entry.track)
        ? { ...entry, userYouTubeId: youtubeId, track: { ...entry.track, youtubeId } } : entry);
      const queue = data.player.queue.map(item => matches(item) ? { ...item, youtubeId } : item);
      await dependencies.save({ library, player: { ...data.player, queue } });
      await navigate({ origin });
      return { ok: true as const };
    },
    async start(origin?: PlaybackOrigin) {
      await settleDeparture();
      if (preparingTab()) return;
      // A follower may resume what the host is playing (for example after autoplay was blocked).
      if (dependencies.following?.()?.playing === false) return proposer()?.({ cmd: "play" });
      if (origin) tabOrigin = origin;
      if (preview.current) {
        if (!preview.current.state.playing) await preview.audio("play");
        return;
      }
      if (embed.available && output === "tab" && (!embedFailedVideo || embedFailedVideo !== playbackVideoId)) {
        const { player } = await dependencies.getData();
        const current = player.queue[player.queueIndex];
        const target = dependencies.followTarget?.();
        if (current) return navigate({ position: target && sameTrack(current, target.track) ? target.positionMs / 1000 : playback.position });
      }
      if (playback.playing || wantsPlay) return;
      await this.command("toggle", undefined, origin);
    },
    async openTab() {
      if (tabId === undefined) throw localizedError("playerThePlayerTabIsClosed");
      await tabStart.stay();
      const tab = await chrome.tabs.update(tabId, { active: true });
      if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
    },
    async playFriendTrack(track: Track, origin?: PlaybackOrigin) {
      const propose = proposer();
      if (propose) return propose({ cmd: "track", track });
      await dependencies.save({ player: { queue: [track], queueIndex: 0, source: "friend" } });
      await navigate({ origin });
    },
    async playLocalTrack(track: Track) {
      if (!track.localAudioId || !/^ai:[a-f0-9]{64}$/.test(track.localAudioId) || track.id !== track.localAudioId) {
        throw localizedError("playerInvalidLocalTrackID");
      }
      assertUnlocked();
      await dependencies.save({ player: { queue: [track], queueIndex: 0, source: "library" } });
      await navigate();
    },
    async removeLocalTrack(id: string) {
      const data = await dependencies.getData();
      const current = data.player.queue[data.player.queueIndex];
      const before = data.player.queue.slice(0, data.player.queueIndex).filter(track => track.localAudioId === id).length;
      let nextPlayer = data.player;
      for (let index = data.player.queue.length - 1; index >= 0; index--) {
        if (data.player.queue[index].localAudioId === id) nextPlayer = mutateQueue(nextPlayer, { type: "queue-remove", index });
      }
      const queue = nextPlayer.queue;
      if (queue.length === data.player.queue.length) return;
      const remainingIndex = data.player.queueIndex - before;
      const queueIndex = remainingIndex >= 0 && remainingIndex < queue.length ? remainingIndex : -1;
      const player = { ...nextPlayer, queueIndex };
      if (!queue.length) return stopEmptyQueue(player);
      await dependencies.save({ player });
      if (current?.localAudioId === id) await navigate({ playing: playback.playing || wantsPlay }).catch(() => {});
    },
    async command(cmd: PlayerCommand, value?: number, origin?: PlaybackOrigin, fromHost = false) {
      if (!["toggle", "next", "prev", "like", "seek", "select", "volume", "mute", "repeat", "shuffle"].includes(cmd)) {
        throw localizedError("playerInvalidPlaybackCommand");
      }
      const following = fromHost ? undefined : dependencies.following?.();
      const resume = cmd === "toggle" && following?.playing === true && !playback.playing;
      if (following && !resume && ["toggle", "next", "prev", "seek", "select"].includes(cmd)) {
        const propose = proposer();
        if (cmd === "toggle") return propose?.({ cmd: following.playing ? "pause" : "play" });
        if (cmd === "next") return propose?.({ cmd });
        if (cmd === "seek" && typeof value === "number" && Number.isFinite(value)) {
          return propose?.({ cmd, positionMs: Math.round(Math.max(0, value) * 1000) });
        }
        assertUnlocked();
      }
      if (["toggle", "next", "prev", "seek", "select"].includes(cmd)) await settleDeparture();
      if (cmd === "toggle" && preparingTab()) return;
      if (origin) tabOrigin = origin;
      const target = resume && !wantsPlay ? dependencies.followTarget?.() : undefined;
      if (target) {
        // The blocked attempt used up the first start, which may bring the tab to the front to unlock playback.
        if (output === "tab" && tabId !== undefined && !adoptedTab) firstTabPlay = true;
        return this.followState(target.track, true, target.positionMs);
      }
      const data = await dependencies.getData();
      if (cmd === "repeat") {
        const modes = ["off", "all", "one"] as const;
        if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 2)) throw localizedError("playerInvalidRepeatSetting");
        const repeat = modes[value ?? (modes.indexOf(data.settings.repeat ?? "off") + 1) % 3];
        await dependencies.save({ settings: { ...data.settings, repeat } });
        return;
      }
      if (cmd === "shuffle") {
        if (value !== undefined && value !== 0 && value !== 1) throw localizedError("playerInvalidShuffleSetting");
        const shuffled = value === undefined ? !data.settings.shuffled : value === 1;
        await dependencies.save({ settings: { ...data.settings, shuffled }, player: shuffleQueue(data.player, shuffled) });
        return;
      }
      if (cmd === "volume") {
        if (!isVolume(value)) throw localizedError("playerSetTheVolumeBetween0And100");
        return updateAudio(data.settings, { volume: value, muted: data.settings.muted });
      }
      if (cmd === "mute") return updateAudio(data.settings, { volume: data.settings.volume, muted: !data.settings.muted });
      if (preview.current) {
        if (cmd === "toggle") await preview.audio(preview.current.state.playing ? "pause" : "play");
        if (cmd === "seek" && typeof value === "number" && Number.isFinite(value)) await preview.audio("seek", value);
        return;
      }
      if (cmd === "select") {
        if (value === undefined || !Number.isInteger(value) || value < 0 || value >= data.player.queue.length) throw localizedError("playerInvalidTrackPosition");
        if (value !== data.player.queueIndex) await record(false);
        await dependencies.save({ player: selectQueueIndex(data.player, value) });
        await radioTrackStarted();
        return navigate();
      }
      if (cmd === "next") return next();
      if (cmd === "prev") {
        if (loadedTrack && playback.position >= 5) { await sendCommand("seek", 0); playback.position = 0; return persistSession(); }
        await dependencies.save({ player: selectQueueIndex(data.player, Math.max(0, data.player.queueIndex - 1)) });
        await radioTrackStarted();
        return navigate();
      }
      if (cmd === "seek") {
        if (typeof value !== "number" || !Number.isFinite(value)) throw localizedError("playerInvalidPlaybackPosition");
        if (typeof value === "number" && Number.isFinite(value)) {
          const position = Math.max(0, playback.duration > 0 ? Math.min(value, playback.duration) : value);
          if (output === "local" || output === "embed" && embed.available) {
            playback.position = position;
            positionAt = Date.now();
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
        // A like is not consent to share: received tracks stay unshared (see defaultShared).
        else data.library.push({ track, liked: true, disliked: false, plays: 0, skips: 0, shared: newEntryShared(track, data), addedAt: Date.now() });
        await dependencies.save({ library: data.library });
        return;
      }
      if (cmd !== "toggle") return;
      if (!data.player.queue.length || data.player.queueIndex < 0) {
        // Friend and radio queues cannot be rebuilt from their source.
        const source = data.player.source;
        return this.play(source === "friend" || source === "radio" ? "mix" : source);
      }
      if (!loadedTrack) return navigate();
      if ((output === "local" || output === "embed" && embed.available) && completedGeneration !== generation) {
        wantsPlay = !playback.playing;
        awaitingPlayback = wantsPlay;
        await sendCommand(wantsPlay ? "play" : "pause");
        return persistSession();
      }
      if (completedGeneration === generation) return navigate();
      if (tabId === undefined || !ports.has(tabId) && !tabStart.pending) return navigate({ position: playback.position });
      await tabStart.finish();
      wantsPlay = !playback.playing;
      awaitingPlayback = wantsPlay;
      if (wantsPlay) {
        playback.needsGesture = false;
        const first = firstTabPlay;
        firstTabPlay = false;
        await tabStart.start(tabId, tabOrigin, first, Date.now());
      }
      await sendCommand(wantsPlay ? "play" : "pause");
      await persistSession();
    },
    stopEmptyQueue,
    /** What a listen-together host shares; undefined while the position is not yet known. */
    async listenPlayback(): Promise<ListenPlaybackReport | undefined> {
      const now = Date.now();
      const stopped = { track: null, playing: false, positionMs: 0, at: now };
      if (preview.current) return stopped;
      const { player } = await dependencies.getData();
      const track = player.queue[player.queueIndex];
      // Spotify-derived metadata is never shared with other listeners.
      if (!track || track.spotifyId || track.id.startsWith("sp:")) return stopped;
      if (awaitingPlayback || playback.playing && !positionAt) return undefined;
      return { track, playing: playback.playing, positionMs: Math.round(playback.position * 1000),
        at: playback.playing ? positionAt : now };
    },
    /** Applies a listen-together member's proposal on the host. It is not a skip by this user. */
    async applyProposal(action: ListenAction): Promise<void> {
      const { player } = await dependencies.getData();
      if (preview.current) return;
      if (action.cmd === "track") {
        // A member's proposal is received, not added by the host.
        markReceived(action.track);
        // Use the position after the addition: a radio may have dropped played tracks from the front.
        const added = await this.queue({ type: "queue-add", tracks: [action.track], next: true });
        const index = player.queueIndex < 0 ? added.queueIndex : added.queueIndex + 1;
        await dependencies.save({ player: selectQueueIndex((await dependencies.getData()).player, index) });
        await radioTrackStarted();
        return navigate();
      }
      if (!player.queue[player.queueIndex]) return;
      if (action.cmd === "seek") return this.command("seek", action.positionMs / 1000);
      if (action.cmd === "next") {
        await settleDeparture();
        return next(false);
      }
      const active = playback.playing || wantsPlay;
      if (action.cmd === "play" && !active) await this.command("toggle");
      else if (action.cmd === "pause" && active) await this.pause();
    },
    /** Applies a playback change made by the listen-together host. */
    async followState(track: Track | null, playing: boolean, positionMs: number): Promise<void> {
      await settleDeparture();
      if (!track) {
        if (playback.playing || wantsPlay) await this.pause();
        return;
      }
      // The host's track is received, not added by this listener.
      markReceived(track);
      const data = await dependencies.getData();
      const current = data.player.queue[data.player.queueIndex];
      const position = positionMs / 1000;
      if (preview.current || !current || !sameTrack(current, track)) {
        await dependencies.save({ player: { queue: [track], queueIndex: 0, source: "friend" } });
        return navigate({ position, playing });
      }
      // Do not restart a track that already finished here while the host is still at its end.
      if (playback.duration > 0 && position >= playback.duration - 1 && completedGeneration === generation) return;
      const active = playback.playing || wantsPlay;
      if (!loadedTrack || completedGeneration === generation
        || output === "tab" && (tabId === undefined || !ports.has(tabId) && !tabStart.pending)) {
        if (playing || active) await navigate({ position, playing });
        return;
      }
      if (playing && !active) await this.command("toggle", undefined, undefined, true);
      else if (!playing && active) await this.pause();
      if (decideSync(positionMs, playback.position * 1000).action === "seek") {
        await this.command("seek", position, undefined, true);
      }
    },
    /** Seeks a playing follower back to the host; true when it did. */
    async followDrift(track: Track, positionMs: number): Promise<boolean> {
      if (preview.current || !playback.playing || awaitingPlayback || !positionAt) return false;
      const { player } = await dependencies.getData();
      const current = player.queue[player.queueIndex];
      if (!current || !sameTrack(current, track)) return false;
      if (playback.duration > 0 && positionMs >= (playback.duration - 1) * 1000) return false;
      if (decideSync(positionMs, playback.position * 1000 + Date.now() - positionAt).action !== "seek") return false;
      await this.command("seek", positionMs / 1000, undefined, true);
      return true;
    },
    async pause() {
      if (!preview.current && !(await dependencies.getData()).player.queue.length) return stopEmptyQueue();
      await settleDeparture();
      await tabStart.finish();
      wantsPlay = false;
      awaitingPlayback = false;
      playback.playing = false;
      if (preview.current?.state.loading) await preview.stop();
      else if (preview.current) await preview.audio("pause");
      else if (output === "tab" && tabId !== undefined && !ports.has(tabId)) {
        const id = tabId;
        const tab = await chrome.tabs.get(id).catch(() => undefined);
        const url = tab?.pendingUrl ?? tab?.url;
        if (!url?.startsWith("https://www.youtube.com/")) await this.tabRemoved(id);
        else if (unexpectedVideo(url)) await releaseTab(id);
        else {
          const result = await chrome.scripting?.executeScript({ target: { tabId: id }, func: () => {
            const video = document.querySelector("video");
            if (!video) return false;
            video.pause();
            return video.paused;
          } }).catch(() => undefined);
          if (!result?.some(frame => frame.result === true)) await stopTab();
        }
      }
      else await sendCommand("pause");
      await persistSession();
    },
    async queue(request: QueueRequest, origin?: PlaybackOrigin): Promise<Extract<QueueResult, { ok: true }>> {
      const data = await dependencies.getData();
      if (request.type === "queue-state") {
        const radio = activeRadio(data);
        return { ok: true as const, queue: data.player.queue, queueIndex: data.player.queueIndex, revision: queueRevision,
          ...(radio ? { radio: { seed: radio.seed, startedAt: radio.startedAt } } : {}) };
      }
      assertUnlocked();
      if (request.type !== "queue-add" && request.revision !== queueRevision) throw localizedError("playerQueueInvalidQueueOperation");
      if (request.type === "queue-select") {
        await this.command("select", request.index, origin);
        return this.queue({ type: "queue-state" });
      }
      let player = mutateQueue(data.player, request);
      if (request.type === "queue-add") {
        for (const track of request.tracks) {
          if (track.localAudioId && !data.aiSongs?.items[track.localAudioId]
            && !data.library.some(entry => entry.track.localAudioId === track.localAudioId)) {
            throw localizedError("playerChooseAnAITrackSavedInYourLibrary");
          }
        }
      }
      if (data.settings.shuffled && !player.queueOrder) player = { ...player, queueOrder: player.queue.map((_, index) => index) };
      if (!player.queue.length) await stopEmptyQueue(player);
      else {
        await dependencies.save({ player });
        if (player.source === "radio") await refillRadio();
        if (request.type === "queue-remove" && request.index === data.player.queueIndex && !preview.current
          && loadedTrack && (tabId !== undefined || output === "local" || embed.available)) {
          await radioTrackStarted();
          await navigate({ playing: playback.playing || wantsPlay });
        }
      }
      dependencies.changed();
      const latest = player.source === "radio" ? (await dependencies.getData()).player : player;
      return { ok: true as const, queue: latest.queue, queueIndex: latest.queueIndex, revision: queueRevision };
    },
    /** Starts a radio from a track, an artist or the listener's taste. Rejected while following a listen-together host. */
    async startRadio(value: RadioSeed, origin?: PlaybackOrigin) {
      assertUnlocked();
      const seed = parseRadioSeed(value);
      const data = await dependencies.getData();
      if (seed.kind === "track" && seed.track.localAudioId && !data.aiSongs?.items[seed.track.localAudioId]
        && !data.library.some(entry => entry.track.localAudioId === seed.track.localAudioId)) {
        throw localizedError("playerChooseAnAITrackSavedInYourLibrary");
      }
      const candidates = radioCandidates(data, seed);
      if (!canStartRadio({ seed, ...candidates })) throw localizedError("radioNotEnoughTracks");
      const first = seed.kind === "track" ? [seed.track] : [];
      const { tracks } = pickRadioTracks({ seed, ...candidates, history: [], queueTail: first,
        count: RADIO_REFILL_COUNT, random: Math.random });
      if (!tracks.length) throw localizedError("radioNotEnoughTracks");
      const player: PlayerState = { queue: [...first, ...tracks], queueIndex: 0, source: "radio" };
      radioEnded = undefined;
      await dependencies.save({ player: data.settings.shuffled ? shuffleQueue(player, true) : player,
        radio: { seed, startedAt: Date.now(), history: [] } });
      await radioTrackStarted();
      await navigate({ origin });
    },
    /** Ends the radio but keeps the queue and the current playback. */
    async stopRadio() {
      const data = await dependencies.getData();
      if (data.player.source !== "radio" && data.radio === undefined) return;
      await dependencies.save({ player: { ...data.player, source: data.player.source === "radio" ? "mix" : data.player.source }, radio: undefined });
    },
    async adjustVolume(direction: 1 | -1) {
      const { settings } = await dependencies.getData();
      const volume = Math.max(0, Math.min(100, settings.volume + direction * VOLUME_STEP));
      await updateAudio(settings, { volume, muted: settings.muted });
    },
    async handleYoutube(id: number, message: YoutubeMessage, sourcePort?: chrome.runtime.Port) {
      if (sourcePort && ports.get(id) !== sourcePort) return;
      // Ignore stale playback/control telemetry while a departure is pending,
      // but permit the old video's genuine end to advance the queue.
      if (id === tabId && departureTimer !== undefined && message.type !== "yt-ended") return;
      if (message.type === "yt-state") metadata.set(id, message);
      if (output !== "tab" || id !== tabId) return;
      const data = await dependencies.getData();
      const track = data.player.queue[data.player.queueIndex];
      if (!track) return;
      if (message.type === "yt-blocked") {
        if (tabStart.pending || !wantsPlay) return;
        playback.needsGesture = true;
        playback.playing = false;
        awaitingPlayback = false;
        wantsPlay = false;
        return persistSession();
      }
      await handlePlayback(message, track, id);
    },
    noteTabReplacement(removedId: number, addedId: number) {
      replacements.set(removedId, addedId);
      tabStart.observeReplacement(removedId, addedId);
    },
    noteTabActivation(info: { tabId: number; windowId: number }) { tabStart.observeActivation(info); },
    async tabActivated(info: { tabId: number; windowId: number }) { await tabStart.activated(info); },
    async tabReplaced(removedId: number, addedId: number) {
      replacements.set(removedId, addedId);
      ports.delete(removedId);
      const previousMetadata = metadata.get(removedId);
      metadata.delete(removedId);
      if (previousMetadata && !metadata.has(addedId)) metadata.set(addedId, previousMetadata);
      if (tabOrigin?.id === removedId) tabOrigin = { ...tabOrigin, id: addedId };
      if (tabId === removedId) {
        tabId = addedId;
        clearDeparture();
        const url = await actualTabUrl(addedId, "");
        if (url) await this.tabUpdated(addedId, url);
      }
      tabStart.observeReplacement(removedId, addedId);
      await persistSession();
    },
    async tabRemoved(id: number) {
      ports.delete(id); metadata.delete(id);
      await releaseTab(id, true);
    },
    async tabUpdated(id: number, url: string) {
      if (id !== tabId) return;
      if (isYoutubeUrl(url) && !unexpectedVideo(url)) return;
      // A URL event can be queued before ended()/navigate() updates the tab.
      // Check the current/pending URL rather than releasing on that stale event.
      const actual = await actualTabUrl(id, url);
      if (!isYoutubeUrl(actual)) return releaseTab(id);
      if (!unexpectedVideo(actual)) return;
      if (!playbackVideoId) return releaseTab(id);
      // YouTube's own autoplay can change the URL before yt-ended reaches the
      // serialized player. Give that notification a chance to navigate() to
      // the next queue entry. No end notification -> relinquish the tab.
      if (departureTimer !== undefined) return;
      const token = generation;
      const timeout = setTimeout(() => {
        const task = async () => {
          if (token !== generation || tabId !== id || departureTimer !== timeout) return;
          const latest = await actualTabUrl(id, actual);
          clearDeparture();
          if (!isYoutubeUrl(latest) || unexpectedVideo(latest)) await releaseTab(id);
          else await reapplyTabAudio(id);
        };
        if (dependencies.runSerialized) dependencies.runSerialized(task);
        else void task();
      }, 1_000);
      departureTimer = timeout;
    },
    async reset() {
      await preview.stop();
      await stopQueuePlayback();
      metadata.clear();
      tabOrigin = undefined;
      await persistSession();
    },
    async view(options: { peers: Record<string, PeerState>; onlinePeerIds: ReadonlySet<string>; network: PlayerView["network"]; overlayEnabled?: boolean }) {
      const data = await dependencies.getData();
      if (options.overlayEnabled !== undefined) data.settings = { ...data.settings, overlayEnabled: options.overlayEnabled };
      const state = createPlayerView(data, playback, options.peers, options.onlinePeerIds, options.network);
      const viewing = preview.current;
      const previewState = viewing && { current: undefined, preview: { ...viewing.state }, playing: viewing.state.playing,
        position: viewing.state.position, duration: viewing.state.duration, needsGesture: viewing.needsGesture,
        sourceName: undefined, playlistSource: undefined };
      const listenBlocked = !viewing && playback.needsGesture && dependencies.following?.()?.playing === true;
      return { ...state, ...previewState, ...(listenBlocked ? { listenBlocked } : {}), ...(radioEnded ? { radioEnded } : {}), videoLookupFailed: !viewing && state.videoLookupFailed, preparing: !viewing && preparingTab(), queueRevision, output: viewing ? "local" as const : output, panelOpen: embed.available, playerTabOpen: tabId !== undefined, playbackTarget: data.settings.playbackTarget };
    },
  };
}
