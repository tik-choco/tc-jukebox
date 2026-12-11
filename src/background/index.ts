import { isLocalizedError, isMessageKey, localizedError, localizedMessage as t } from "../shared/localized-message";
import { AppError, formatAppError } from "../shared/app-error";
import { MistaiError } from "@tik-choco/mistai";
import { classifyLibraryUrl, type LibraryAddDetailsFailure, type LibraryAddResult } from "../shared/library-add";
import { globalConnectionState } from "../shared/global-connection";
import { connectionRetryDelay } from "../shared/connection-retry";
import { createVisualizerRouter } from "./visualizer";
import { PeerVersions } from "./peer-versions";
import { validBeatLockScore } from "../shared/beat-lock-score";
import { selectSharedEntries } from "./shared-selection";
import { normalizeThemeSettings } from "../shared/theme-settings";
import { isEd25519DidKey } from "@tik-choco/mistseed/identity";
import { entryRating, normalizeTag, normalizeTags, tasteProfile } from "../core/features";
import { sanitizeTrack, toWireTrack } from "../core/protocol";
import { trackKeys } from "../core/recommender";
import type { LibraryEntry, PeerState, SharedTrack, Track } from "../core/types";
import { CONSENT_VERSION, isGlobalMode, recommendationsAllowed } from "../shared/consent";
import type { ConsentUpdate } from "../shared/consent";
import type {
  AiModelsResult, AiSettingsUpdateResult, DashboardRequest, DashboardResult, NowPlayingListened, NowPlayingResult, NowPlayingState,
  FriendOffscreenRequest, GlobalRejoinRequest, OffscreenEvent, PlaybackRequest, PlaybackRequestContext, OverlayInbound, OverlayOutbound, OverlayVisibilityRequest, PanelInbound, PanelOutbound,
  PlaylistListResult, PlaylistMutationResult, PlaylistPickerRequest, PlaylistRequest, TrackCreditsResult, EnrichResult,
  PageMediaCommand, PageMediaReply, PageMediaSample, PageMediaState, PlayerView, PopupPage,
  OffscreenNetworkReason, PopupRequest, PopupStateResult, PublishMessage, YoutubeInbound,
} from "../shared/messages";
import type { FriendOffscreenCommand, FriendReply } from "../shared/friends";
import { MAX_FRIEND_NAME } from "../shared/friends";
import { AI_TASKS, defaultAiSettings, MISTL_BASE_URL, normalizeAiBaseUrl, parseAiConfig, parseAiLocalSettings, parseAiSettings, resolveAiTarget } from "../shared/ai-config";
import type { AiEnrichment, AiStatus, AiTarget, AiTaskId } from "../shared/ai-config";
import { aiTarget, aiTargetRequiresApproval, hasAiConsent } from "../shared/ai-consent";
import { AiConsentRequiredError, aiRpcFailure, MistlOriginNotAllowedError } from "../shared/ai-errors";
import { listAiModels } from "../shared/ai-http";
import { isYouTubeMusicMetadata } from "../shared/listening";
import { createMetadataDeps, enrichKeyless, fetchTrackCredits, MetadataError, readCachedCredits } from "../shared/metadata";
import type { TrackCredits } from "../shared/metadata";
import { connectSpotify, importSpotifyUrl, importTopTracks, refreshSpotify, SpotifyApiError, spotifyLoginError, spotifyLoginLocalizedError } from "../shared/spotify";
import { isSpotifyEnabled, resolveSpotifyClientId } from "../shared/spotify-config";
import { parseSpotifyUrl } from "../shared/spotify-url";
import { anonymousPeerName, anonymousShareMigration, MAX_OVERLAY_HIDDEN_SITES, normalizeOverlaySite, overlaySiteFromUrl, readLocal, writeLocal } from "../shared/storage";
import type { LocalData, LocalLibraryEntry, Settings, SpotifyAuth } from "../shared/storage";
import { changesVaultData, preparePersistencePatch } from "../shared/persistence";
import { pruneLibraryTombstones } from "../shared/library-tombstones";
import { createVaultBridge } from "./vault";
import type { VaultDataRequest, VaultDataResult } from "./vault";
import { pruneMixTombstones } from "../shared/mixes";
import { playlistTrackIdentity, prunePlaylistTombstones } from "../shared/playlists";
import { pagePlaybackVideoKey, playlistPageTrackId } from "../shared/playlist-page";
import { localPageArtwork } from "../shared/page-artwork";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import { fetchYouTubeTrack, parseYouTubeUrl, youtubeThumbnail } from "../shared/youtube";
import { nowPlayingPage, nowPlayingSource, toListenedTrack } from "./listened";
import { expirePeers } from "./peers";
import { limitStoredPeers } from "../core/peer-cache";
import { createPlayerController } from "./player";
import { defaultShared } from "./library-sharing";
import { ensureEmbedReferrer } from "./embed-referrer";
import { startDevReload } from "./dev-reload";
import { createAiQueue, requireAiHost } from "./ai-queue";
import { friendShare } from "./friends";
import { recommendationsWithFriends } from "../shared/friend-recommendations";
import { createMixManager } from "./mixes";
import { createTextPlaylistManager } from "./text-playlists";
import { createPlaylistManager } from "./playlists";
import { validatePlaylistTrack } from "./playlist-validation";
import { reconcilePlaylistQueue } from "./playlist-playback";
import { createOverlayTabs } from "./overlay-tabs";
import type { PlaybackOrigin } from "./tab-start";
import { deleteExtensionDatabases } from "./clear-data";
import { createListeningLog } from "./listening-log";
import { createAiSongManager, songReferencePatch } from "./ai-songs";
import { AI_SONG_ID, isAiSongTrack, publicMusicLibrary } from "../shared/ai-songs";
import { isAiSongDashboardRequest, isAiSongInternalRequest } from "../shared/ai-song-messages";
import type { AiSongContextReply, AiSongContextRequest, AiSongDashboardRequest, AiSongInternalRequest, AiSongOffscreenRequest, AiSongReply } from "../shared/ai-song-messages";
import type { LocalAudioEvent } from "../shared/local-audio";
import { MAX_GLOBAL_AI_SONG_BYTES, type GlobalAiDashboardRequest, type GlobalAiPreviewEvent, type GlobalAiPreviewRequest } from "../shared/global-ai";
import { createGlobalAiCatalog } from "./global-ai-catalog";
import { createSleepTimer, SLEEP_ALARM } from "./sleep-timer";
import { createListenController } from "./listen";
import type { ListenCommand, ListenOffscreenRequest } from "../shared/listen";
import { createSmartPlaylistManager } from "./smart-playlists";
import { isSmartPlaylistRequest } from "../shared/smart-playlist-messages";
import { createSmartVaultBridge } from "./smart-vault";
import type { SmartVaultRequest, SmartVaultResult } from "./smart-vault";
import { createRadioVaultBridge } from "./radio-vault";
import type { RadioVaultRequest, RadioVaultResult } from "./radio-vault";
import { createRadioStationManager } from "./radio-stations";
import { isRadioStationRequest } from "../shared/radio-station-messages";
import type { RadioStationResult } from "../shared/radio-station-messages";
import { reconcileSmartQueue } from "./smart-playback";
import { emptySmartPlaylists } from "../shared/smart-playlists";
import { createLyricsService } from "./lyrics";
import type { LyricsRequest, LyricsResult, LyricsTranslationRequest, LyricsTranslationResult, LyricsTranslationState } from "../shared/lyrics-types";
import { createLyricsTranslationManager } from "./lyrics-translation";
import type { LyricsTranslationCurrent } from "./lyrics-translation";
import { createLyricsTranslationCache } from "../shared/lyrics-translation-cache";
import { configureNetworkDiagnostics, initializeNetworkDiagnostics, networkDiagnostics } from "../shared/network-diagnostics";
import type { NetworkDiagnosticEntry, NetworkDiagnosticsRequest, NetworkDiagnosticsResult } from "../shared/network-diagnostics";

declare const __DEV__: boolean;

typeof __DEV__ !== "undefined" && __DEV__ && startDevReload();

const dashboardUrl = chrome.runtime.getURL("dashboard.html");
const panelUrl = chrome.runtime.getURL("player.html");
const popupUrl = chrome.runtime.getURL("popup.html");
const offscreenUrl = chrome.runtime.getURL("offscreen.html");
let offscreenDiagnosticsSetting = Promise.resolve();
const diagnosticsReady = initializeNetworkDiagnostics(enabled => {
  const request: NetworkDiagnosticsRequest = { target: "offscreen", type: "network-diagnostics", action: "recording", enabled };
  offscreenDiagnosticsSetting = chrome.runtime.sendMessage(request).then(() => {}, () => {});
});
const peerExpiryAlarm = "peer-expiry";
const metadataAlarm = "metadata-enrichment";
const offscreenRetryAlarm = "offscreen-retry";
const MAX_OFFSCREEN_ATTEMPTS = 6;
const OFFSCREEN_STABLE_MS = 60_000;
const metadataBatchSize = 3;
const nowPlayingHistorySize = 200;
const nowPlayingEventPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const overlays = new Set<chrome.runtime.Port>();
const overlayUrls = new Map<number, string>();
const vaultPorts = new Set<chrome.runtime.Port>();
const overlayTabs = createOverlayTabs();
const panels = new Set<chrome.runtime.Port>();
const popups = new Map<chrome.runtime.Port, number | undefined>();
const youtubePorts = new Map<number, chrome.runtime.Port>();
const globalAiCatalog = createGlobalAiCatalog();
const lyrics = createLyricsService({ storage: chrome.storage.local, permissions: chrome.permissions,
  version: chrome.runtime.getManifest().version,
  isCurrent: id => !player.preview.current && local.player.queue[local.player.queueIndex]?.id === id });
chrome.permissions.onRemoved?.addListener(() => { void lyrics.permissionsRemoved().catch(() => {}); });
const listeningLog = createListeningLog({ storage: chrome.storage.local, enabled: () => local.settings.listeningLogEnabled !== false });
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.lyricsConsent) lyrics.cancel();
  // A running composition re-checks its consent and destination; offscreen documents cannot observe storage.
  if (area === "local" && (changes.aiConsent || changes.consent || changes.settings)) {
    const message: AiSongOffscreenRequest = { target: "offscreen", type: "ai-approval-changed" };
    void chrome.runtime.sendMessage(message).catch(() => {});
  }
});
interface PagePlayback {
  site: string;
  origin: string;
  documentId?: string;
  // Current watch-page association only; never copied into the library or np-* payloads.
  youtubePageKey?: string | null;
  track: Track;
  album?: string;
  playing: boolean;
  pageTarget: string;
  // Changes on playback transitions / new songs, not periodic position samples.
  activeAt?: number;
  media?: PageMediaSample;
}
// Display and explicit page operations only. Automatic imports use np-listened
// and its independent music-metadata validation, never this snapshot.
let pagePlaybackByTab: Partial<Record<number, PagePlayback>> = {};
// Thumbnails are transient local UI data, not library artwork or session records.
const pageThumbnails = new Map<number, { target: string; thumbnail: string }>();
const nearby = new Set<string>();
let local: LocalData;
const peerVersions = new PeerVersions();
let offscreenContext: chrome.runtime.ExtensionContext | undefined;
type OffscreenRecovery = { attempts: number; retryAt: number; ready?: { contextId: string; at: number } };
let offscreenRecovery: OffscreenRecovery | undefined;
let initialized: Promise<void> | undefined;
let pending = Promise.resolve();
let recommendationTimer: ReturnType<typeof setTimeout> | undefined;
let lastPublish: string | undefined;
let lastFriendPublish: number | undefined;
let spotifyConnecting = false;
let spotifyError: string | undefined;
let spotifyGeneration = 0;
let spotifyRefresh: { auth: SpotifyAuth; promise: Promise<SpotifyAuth> } | undefined;
let dataGeneration = 0;
let highScoreGeneration: string | undefined;

async function getHighScoreGeneration(create: boolean): Promise<string | undefined> {
  if (highScoreGeneration !== undefined) return highScoreGeneration;
  const stored = await chrome.storage.session.get("beatLockGeneration");
  if (typeof stored.beatLockGeneration === "string") {
    highScoreGeneration = stored.beatLockGeneration;
  } else if (create) {
    const generation = crypto.randomUUID();
    await chrome.storage.session.set({ beatLockGeneration: generation });
    highScoreGeneration = generation;
  }
  return highScoreGeneration;
}
let aiDiscovery = new AbortController();
let metadataRequests = new AbortController();
let stateQueued = false;
let metadataDeps: ReturnType<typeof createMetadataDeps> | undefined;
let metadataPending = Promise.resolve();
const metadataJobs = new Map<string, Promise<void>>();
// Concurrent credit requests for one track share a single lookup.
const creditJobs = new Map<string, Promise<{ credits: TrackCredits; complete: boolean }>>();
const metadataAttempts = new Map<string, number>();
const libraryAddSubmissions = new Map<string, string>();
let metadataBatchRunning: AbortSignal | undefined;
let metadataBatchRequested = false;
// "Tag now" waits for the metadata batch: songs become tagging targets only after their info check.
let manualTaggingRequested = false;
let metadataRetryRequested = false;

function run<T>(task: () => Promise<T>): Promise<T> {
  const operation = pending.then(async () => {
    await (initialized ??= initialize().catch((error) => {
      initialized = undefined;
      throw error;
    }));
    return task();
  });
  pending = operation.then(() => undefined, () => undefined);
  return operation;
}

let librarySyncQueued = false;

function enqueue(task: () => Promise<unknown>): void {
  void run(task).catch(() => console.warn("Could not finish processing a TC Jukebox background task."));
}

function errorResult(error: unknown): Extract<DashboardResult, { ok: false }> {
  if (error instanceof AppError) {
    return {
      ok: false,
      errorCode: error.code,
      ...(error.params.length ? { errorParams: [...error.params] } : {}),
      ...(error.detailCode ? { errorDetailCode: error.detailCode } : {}),
      error: formatAppError(error),
    };
  }
  if (isLocalizedError(error)) {
    const params = Array.isArray(error.params) ? error.params : [];
    return {
      ok: false,
      errorCode: error.code,
      ...(params.length ? { errorParams: [...params] } : {}),
      error: t(error.code, ...params),
    };
  }
  if (error instanceof MistaiError || error instanceof MistlOriginNotAllowedError || error instanceof AiConsentRequiredError) {
    return aiRpcFailure(error, t("errActionFailed"));
  }
  if (error instanceof Error && isMessageKey(error.message)) {
    return { ok: false, errorCode: error.message, error: t(error.message) };
  }
  return { ok: false, errorCode: "errActionFailed", error: t("errActionFailed") };
}

type NetworkChangeReason = OffscreenNetworkReason | "offscreen-start" | "offscreen-sync-failed" | "offscreen-reported" | "global-disabled";

async function persistLocalPatch(patch: Partial<LocalData>): Promise<Partial<LocalData>> {
  const saved = await writeLocal(patch);
  // Only a real loss of cached peers triggers the rebuild, so repeated quota hits cannot loop.
  const peersCleared = saved.peers !== patch.peers && saved.peers && !Object.keys(saved.peers).length
    && Object.keys(patch.peers ?? local.peers).length > 0;
  if (peersCleared) nearby.clear();
  local = { ...local, ...saved };
  // The quota fallback empties recommendations; rebuild the friend-derived ones.
  if (peersCleared) scheduleRecommendations();
  return saved;
}

async function save(patch: Partial<LocalData>, fromVault = false, networkReason?: NetworkChangeReason, networkError?: unknown): Promise<void> {
  let evictedPeerIds: string[] = [];
  if (patch.peers) {
    const peers = limitStoredPeers(patch.peers);
    if (peers !== patch.peers) {
      evictedPeerIds = Object.keys(patch.peers).filter(id => !Object.hasOwn(peers, id));
      patch = { ...patch, peers,
        onlinePeerIds: (patch.onlinePeerIds ?? local.onlinePeerIds).filter(id => Object.hasOwn(peers, id)),
        recommendations: recommendationsWithFriends(patch.library ?? local.library, Object.values(peers), patch.friendState ?? local.friendState) };
    }
  }
  // Any player that is not a radio ends the radio, whichever code path replaced it.
  if (patch.player && patch.player.source !== "radio" && local.radio !== undefined && !Object.hasOwn(patch, "radio")) {
    patch = { ...patch, radio: undefined };
  }
  const previousLibrary = local.library;
  const previousSongs = local.aiSongs;
  if (!fromVault) patch = preparePersistencePatch(local, patch);
  if (fromVault && patch.aiSongs) {
    for (const id of Object.keys(patch.aiSongs.deleted)) {
      if (local.player.queue.some(track => track.localAudioId === id)) await player.removeLocalTrack(id);
    }
    patch = { ...patch, ...songReferencePatch({ ...local, ...patch }, patch.aiSongs) };
  }
  const queueBeforeReconcile = (patch.player ?? local.player).queue;
  if (patch.playlists) {
    const current = patch.player ?? local.player;
    const next = reconcilePlaylistQueue(current, local.playlists, patch.playlists, patch.library ?? previousLibrary);
    if (next !== current) patch = { ...patch, player: next };
  }
  if (patch.smartPlaylistsV1) {
    const current = patch.player ?? local.player;
    const next = reconcileSmartQueue(current, local.smartPlaylistsV1 ?? emptySmartPlaylists(), patch.smartPlaylistsV1, patch.library ?? previousLibrary);
    if (next !== current) patch = { ...patch, player: next };
  }
  if (queueBeforeReconcile.length && patch.player?.queue.length === 0) await player.stopEmptyQueue();
  const previousNetwork = local.network;
  patch = await persistLocalPatch(patch);
  if (networkDiagnostics.enabled && patch.network !== undefined && patch.network !== previousNetwork) {
    networkDiagnostics.record("status", patch.network === "error" ? "error" : "info", () => ({
      event: "transition", previousStatus: previousNetwork, status: patch.network, reason: networkReason, error: networkError,
    }));
  }
  for (const id of evictedPeerIds) nearby.delete(id);
  if (patch.aiSongs && local.consent?.global === "share") await syncOffscreen(true);
  if (fromVault && patch.aiSongs) {
    for (const song of Object.values(previousSongs?.items ?? {})) {
      if (song.visibility === "friends" && patch.aiSongs.items[song.id]?.visibility !== "friends") {
        void chrome.runtime.sendMessage({ target: "offscreen", type: "ai-song-revoke", id: song.id }).catch(() => {});
      }
    }
  }
  if (!fromVault) {
    const types = [
      ...(changesVaultData(patch) ? ["vault-data-changed"] : []),
      ...(Object.hasOwn(patch, "smartPlaylistsV1") ? ["smart-vault-data-changed"] : []),
      ...(Object.hasOwn(patch, "radioStationsV1") ? ["radio-vault-data-changed"] : []),
    ];
    for (const type of types) for (const port of vaultPorts) {
      try { port.postMessage({ type }); } catch { vaultPorts.delete(port); }
    }
  }
  if (patch.library) {
    scheduleRecommendations();
    // Coalesce bursts of library writes (imports, metadata fills) into one publish; selecting the shared tracks scales with the library.
    if (!librarySyncQueued) {
      librarySyncQueued = true;
      // run() can reject before the task starts (failed initialization); clear the flag there too so later edits still publish.
      void run(async () => { librarySyncQueued = false; await syncOffscreen(); }).catch(() => {
        librarySyncQueued = false;
        console.warn("Could not finish processing a TC Jukebox background task.");
      });
    }
  }
  queueOverlayState();
}

const vault = createVaultBridge({ getData: () => local, save: patch => save(patch, true) });
const smartVault = createSmartVaultBridge({ getData: () => local, save: patch => save(patch, true) });
const radioVault = createRadioVaultBridge({ getData: () => local, save: patch => save(patch, true) });

const player = createPlayerController({
  getData: async () => ({ ...local, library: structuredClone(local.library) }),
  save,
  changed: queueOverlayState,
  runSerialized: enqueue,
  ensureOffscreen: syncOffscreen,
  // A follower waits for the host's next track instead of advancing on its own.
  onEnded: async () => await sleepTimer.ended() || !!listen.following,
  following: () => listen.following,
  followTarget: () => listen.target,
  propose: () => listen.guestControl ? async action => {
    const result = await sendListenCommand({ type: "propose", action });
    if (!result.ok) throw new Error(result.error);
  } : undefined,
  findReusableTab: (origin, allowRemote) => {
    // Use the same own/representative page priorities as the overlay/popup.
    // An own page can still be shown in its mini-player while another output
    // is playing; remote pages are eligible only when they were represented.
    const own = origin && [...overlays].find(port => port.sender?.tab?.id === origin.id && port.sender.documentId);
    const receiver: PageReceiver = own ? { kind: "overlay", sender: own.sender } : { kind: "popup", tabId: origin?.id };
    const selection = selectedPage(receiver, allowRemote);
    return selection?.page.site === "YouTube" ? selection.tabId : undefined;
  },
  onTabAdopted: id => setPagePlayback(id),
  playCounted: track => { void listeningLog.count(track); },
});
const visualizer = createVisualizerRouter(chrome.runtime.id, () => player.analysisTarget);
const sleepTimer = createSleepTimer({ pause: async () => {
  // Otherwise the host's next change would start playback again.
  if (listen.member) await sendListenCommand({ type: "leave" }).catch(() => {});
  await player.pause();
}, changed: queueOverlayState });
const listen = createListenController({
  player, enqueue,
  report: playback => {
    const request: ListenOffscreenRequest = { target: "offscreen", type: "listen-playback", nodeId: local.nodeId!, ...playback };
    return chrome.runtime.sendMessage(request);
  },
});

const aiSongs = createAiSongManager({
  run, getData: () => local, save, ensureOffscreen: syncOffscreen, isCurrent: () => dataGeneration,
  play: track => player.playLocalTrack(track), remove: id => player.removeLocalTrack(id),
  send: request => chrome.runtime.sendMessage(request),
});

async function aiSongContext(request: AiSongContextRequest): Promise<AiSongContextReply> {
  // Playback can request metadata while the serialized writer awaits the offscreen load.
  const data = local;
  if (!data) return { ok: false };
  if (request.scope === "song") {
    if (typeof request.id !== "string" || !AI_SONG_ID.test(request.id)) return { ok: false };
    return { ok: true, song: data.aiSongs?.items[request.id] };
  }
  const enabled = hasAiConsent(data);
  if (request.scope === "sharing") {
    const ids = enabled ? Object.values(data.aiSongs?.items ?? {}).filter(song => !song.source && song.visibility === "friends").map(song => song.id) : [];
    return { ok: true, sharing: { enabled, ids } };
  }
  if (request.scope !== "ai") return { ok: false };
  const task = request.task ?? "composition";
  if (!AI_TASKS.some(item => item.id === task)) return { ok: false };
  const approved = hasAiConsent(data, task) ? resolveAiTarget(data.settings, task) : undefined;
  const httpAllowed = !!approved && (approved.mode !== "http" || await requireAiHost(approved.baseUrl).then(() => true, () => false));
  if (data.settings.ai.updatedAt !== local.settings.ai.updatedAt || data.consent !== local.consent || data.aiConsent !== local.aiConsent) {
    return { ok: false };
  }
  const ai = approved ?? defaultAiSettings;
  return { ok: true, ai: { settings: { ai: httpAllowed ? ai : { ...ai, apiKey: "" } },
    consent: data.consent, aiConsent: approved && data.aiConsent ? { at: data.aiConsent.at, target: aiTarget(approved) } : undefined,
    httpAllowed, aiRevision: data.settings.ai.updatedAt } };
}

const panelReadyWaiters = new Set<() => void>();
let pendingPanelStarts = 0;

function waitForPlayerPanel(): Promise<void> {
  if (player.panelAvailable) return Promise.resolve();
  return new Promise(resolve => {
    const ready = () => {
      clearTimeout(timeout);
      panelReadyWaiters.delete(ready);
      resolve();
    };
    const timeout = setTimeout(ready, 2500);
    panelReadyWaiters.add(ready);
  });
}

function playbackOrigin(tab: chrome.tabs.Tab | undefined): PlaybackOrigin | undefined {
  return isTabId(tab?.id) ? { id: tab.id, windowId: tab.windowId } : undefined;
}

async function runPlayback<T>(request: PlaybackRequestContext, sender: chrome.runtime.MessageSender, play: (origin?: PlaybackOrigin) => Promise<T>): Promise<T> {
  const windowId = sender.tab?.windowId ?? request.windowId;
  const source = playbackOrigin(sender.tab);
  const origin = source ? Promise.resolve(source) : chrome.tabs.query({
    active: true, ...(isTabId(windowId) ? { windowId } : { lastFocusedWindow: true }),
  }).then(([tab]) => playbackOrigin(tab), () => undefined);
  const target = local?.settings.playbackTarget ?? request.playbackTarget;
  // Open synchronously on the click message so Chrome sees the extension user gesture.
  const open = target === "panel" && !player.panelAvailable && isTabId(windowId) && chrome.sidePanel?.open
    ? chrome.sidePanel.open({ windowId }).then(() => true, () => false) : undefined;
  if (open) pendingPanelStarts++;
  try {
    if (await open) await waitForPlayerPanel();
    const returnTo = await origin;
    return await run(() => play(returnTo));
  } finally {
    if (open) pendingPanelStarts--;
  }
}

const aiQueue = createAiQueue({
  run, save, getData: () => local, findCurrent: findCurrentEntry,
  getGeneration: () => dataGeneration, getMetadataDeps: requestMetadata,
  metadataAllowed,
  // An attempted check that left metaCheckedAt unset failed. Manual tagging runs after the batch ends.
  metadataCheckFailed: entry => entry.metaCheckedAt === undefined && !metadataBatchRunning
    && metadataAttempts.has(entryJobKey(entry)),
  apply: (entry, result) => applyMetadata(entry, {
    ...entry.track,
    ...("tags" in result ? { tags: result.tags } : "name" in result ? result.name : undefined),
  }, false, result),
});
const mixes = createMixManager({ run, save, getData: () => local, getGeneration: () => dataGeneration, requestAi: aiQueue.requestMix });
const playlists = createPlaylistManager({ run, save, getData: () => local });
const textPlaylists = createTextPlaylistManager({ run, getData: () => local, requestAi: aiQueue.requestPlaylist, createPlaylist: playlists.handle });
/** The only instance of the translation cache. */
const lyricsTranslationCache = createLyricsTranslationCache();
const lyricsTranslation = createLyricsTranslationManager({
  getData: () => local, requestAi: aiQueue.requestLyrics, cache: lyricsTranslationCache, current: lyricsForTranslation,
  isCurrent: id => !player.preview.current && local.player.queue[local.player.queueIndex]?.id === id,
});

/** The current track and the background's own lyrics for it. Pages never supply the lyrics text. */
async function lyricsForTranslation(): Promise<LyricsTranslationCurrent> {
  const view = await run(() => playerView());
  const track = view.current?.track;
  const preview = !!view.preview;
  if (!track || preview || isAiSongTrack(track)) return { track, preview };
  const result = await lyrics.get(view);
  return { track, preview, lyrics: result.status === "ready" ? result.lyrics : undefined };
}

/** True when a destination approved before is no longer approved, or the lyrics task lost its destination. */
function lyricsAiWithdrawn(settings: Settings, updates: Partial<LocalData>): boolean {
  if (resolveAiTarget(local.settings, "lyrics") && !resolveAiTarget(settings, "lyrics")) return true;
  if (!Object.hasOwn(updates, "aiConsent")) return false;
  const approved = (consent: LocalData["aiConsent"]) => consent ? consent.targets ?? [consent.target] : [];
  const next = approved(updates.aiConsent);
  return approved(local.aiConsent).some(target => !next.includes(target));
}
const smartPlaylists = createSmartPlaylistManager({ run, save, getData: () => local });
const radioStations = createRadioStationManager({ run, save, getData: () => local });

function queueOverlayState(): void {
  visualizer.sync();
  listen.changed();
  if (stateQueued || (!overlays.size && !panels.size && !popups.size)) return;
  stateQueued = true;
  enqueue(async () => {
    stateQueued = false;
    notifyPopupState();
    await sendOverlayState();
  });
}

function isTabId(id: unknown): id is number {
  return typeof id === "number" && Number.isInteger(id) && id >= 0;
}

function connectPopup(port: chrome.runtime.Port): void {
  popups.set(port, undefined);
  port.onMessage.addListener((message: { type?: string; tabId?: number } | null) => {
    if (message?.type === "popup-watch" && isTabId(message.tabId)) popups.set(port, message.tabId);
  });
  port.onDisconnect.addListener(() => popups.delete(port));
}

function notifyPopupState(tabId?: number): void {
  for (const [port, watchedTabId] of popups) {
    if (tabId !== undefined && tabId !== watchedTabId) continue;
    try { port.postMessage({ type: "popup-state-changed" }); } catch { popups.delete(port); }
  }
}

function postOverlay(port: chrome.runtime.Port, message: OverlayOutbound): void {
  try { port.postMessage(message); } catch { overlays.delete(port); }
}

function pagePlaybackForOverlay(sender: chrome.runtime.MessageSender | undefined, tabId: number | undefined): PagePlayback | undefined {
  if (!local.consent?.autoImport || tabId === undefined || tabId === player.tabId || !sender) return;
  const origin = nowPlayingPage(sender)?.origin;
  const page = pagePlaybackByTab[tabId];
  if (!page || page.origin !== origin || page.documentId !== sender.documentId) return;
  if (page.youtubePageKey !== undefined) {
    const url = overlayUrls.get(tabId) ?? sender.tab?.url ?? sender.url;
    if (page.youtubePageKey !== pagePlaybackVideoKey(url)) return;
  }
  return page;
}

function overlaySenderSite(sender: chrome.runtime.MessageSender | undefined): string | undefined {
  if (sender?.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id === undefined || sender.tab.id < 0) return;
  // The browser supplies the frame URL even when host permissions redact tab.url.
  const host = overlaySiteFromUrl(sender.tab.url ?? sender.url);
  if (host && (sender.url === undefined || overlaySiteFromUrl(sender.url) === host)) return host;
}

async function playerView() {
  const view = await player.view({
    peers: local.peers,
    onlinePeerIds: new Set(local.onlinePeerIds),
    network: local.network,
    overlayEnabled: local.settings.overlayEnabled,
  });
  return { ...view, sleepTimer: sleepTimer.view, consentPending: !local.consent, recommendationsEnabled: recommendationsEnabled(),
    allSitesEnabled: false };
}

function remotePageAllowed(state: PlayerView): boolean {
  return !state.playing && !state.preparing && !state.preview;
}

type PageReceiver = { kind: "overlay"; sender: chrome.runtime.MessageSender | undefined }
  | { kind: "popup"; tabId?: number };
type PageSelection = { tabId: number; page: PagePlayback; remote: boolean };

function selectedPage(receiver: PageReceiver, allowRemote: boolean): PageSelection | undefined {
  const tabId = receiver.kind === "popup" ? receiver.tabId : receiver.sender?.tab?.id;
  if (!local.consent?.autoImport) return;
  if (receiver.kind === "overlay") {
    const own = pagePlaybackForOverlay(receiver.sender, tabId);
    if (own && tabId !== undefined) return { tabId, page: own, remote: false };
    if (tabId === undefined || tabId === player.tabId) return;
  }
  if (!allowRemote) return;
  // Require a live source document, including after a service worker restart.
  // A paused song is eligible only if it has actually been playing before.
  let selected: PageSelection | undefined;
  for (const port of overlays) {
    const id = port.sender?.tab?.id;
    if (id === undefined || !port.sender?.documentId) continue;
    const page = pagePlaybackForOverlay(port.sender, id);
    if (id === tabId) {
      if (page && receiver.kind === "popup") return { tabId: id, page, remote: false };
      continue;
    }
    if (!page || (!page.playing && page.activeAt === undefined)) continue;
    if (!selected || Number(page.playing) > Number(selected.page.playing)
      || page.playing === selected.page.playing && (page.activeAt ?? 0) > (selected.page.activeAt ?? 0)) {
      selected = { tabId: id, page, remote: true };
    }
  }
  return selected;
}

function pageView(selection: PageSelection, includeOwnThumbnail = false): PopupPage {
  const { tabId, page, remote } = selection;
  const entry = findEntryByKeys(page.track, local.library);
  return {
    trackId: page.track.id, site: page.site, title: page.track.title, artist: page.track.artist,
    pageTarget: page.pageTarget, ...(page.media ? { media: page.media } : {}),
    ...(remote ? { remote: true as const } : {}),
    ...(remote || includeOwnThumbnail ? {
      thumbnail: pageThumbnails.get(tabId)?.target === page.pageTarget ? pageThumbnails.get(tabId)?.thumbnail : undefined,
    } : {}),
    playing: page.playing, inLibrary: Boolean(entry), liked: entry?.liked ?? false,
  };
}

function pageActivityTime(): number {
  return Math.max(Date.now(), ...Object.values(pagePlaybackByTab).map(page => (page?.activeAt ?? 0) + 1));
}

async function sendOverlayState(ports?: Iterable<chrome.runtime.Port>): Promise<void> {
  const state = await playerView();
  // Never resurrect a snapshot taken before the extension acquired this tab.
  if (player.tabId !== undefined && pagePlaybackByTab[player.tabId]) {
    const next = { ...pagePlaybackByTab };
    delete next[player.tabId];
    pageThumbnails.delete(player.tabId);
    await chrome.storage.session.set({ pagePlaybackByTab: next });
    pagePlaybackByTab = next;
  }
  if (!ports) {
    for (const port of panels) postPanel(port, { type: "state", state, queue: local.player.queue });
  }
  for (const port of ports ?? overlays) {
    if (!overlays.has(port)) continue;
    const tabId = port.sender?.tab?.id;
    const tabUrl = tabId === undefined ? undefined : overlayUrls.get(tabId);
    const trackId = playlistPageTrackId(tabUrl ?? port.sender?.tab?.url ?? port.sender?.url);
    const addedToLibrary = !!trackId && local.library.some(entry => entryKeys(entry).includes(trackId));
    const selection = selectedPage({ kind: "overlay", sender: port.sender }, remotePageAllowed(state));
    const playback = selection?.page;
    const page = selection && playback && {
      ...pageView(selection),
      ...(!selection.remote ? {
        ...(playback.album ? { album: playback.album } : {}),
        ...(playback.youtubePageKey !== undefined ? { youtubePageKey: playback.youtubePageKey } : {}),
        artwork: playback.track.artwork ?? (playback.youtubePageKey ? youtubeThumbnail(playback.youtubePageKey.slice(3)) : undefined),
      } : {}),
    };
    const host = overlaySenderSite(port.sender);
    const siteHidden = host !== undefined && local.settings.overlayHiddenSites.includes(host);
    const tab = tabId === undefined ? undefined : local.overlayUiDefault
      ? await overlayTabs.ensure(tabId, local.overlayUiDefault) : overlayTabs.get(tabId);
    postOverlay(port, { type: "state", state, urlTrackId: trackId ?? null, addedToLibrary, siteHidden, tabHidden: tab?.hidden ?? false, overlayUi: tab?.overlayUi, isPlayerTab: tabId !== undefined && tabId === player.tabId, page });
  }
}

function postPanel(port: chrome.runtime.Port, message: PanelOutbound): void {
  try { port.postMessage(message); } catch { /* The disconnect listener releases playback. */ }
}

function connectPanel(port: chrome.runtime.Port): void {
  panels.add(port);
  port.onDisconnect.addListener(() => {
    panels.delete(port);
    player.panelDisconnected(port);
    enqueue(() => player.panelHidden(port));
  });
  port.onMessage.addListener((message: PanelInbound) => {
    if (!panels.has(port)) return;
    if (message.type === "panel-stopped") {
      player.panelStopped(port, message.generation);
      return;
    }
    void run(async () => {
      if (!panels.has(port)) return;
      switch (message.type) {
        case "panel-ready":
          await ensureEmbedReferrer();
          if (!panels.has(port)) return;
          await player.panelReady(port, pendingPanelStarts > 0);
          for (const ready of panelReadyWaiters) ready();
          queueOverlayState();
          break;
        case "panel-hidden": await player.panelHidden(port); break;
        case "panel-event": await player.handleEmbed(port, message.generation, message.event); break;
        case "panel-command":
          if (message.cmd === "select") throw new AppError("errQueueInvalid");
          await player.command(message.cmd, message.value);
          break;
        case "sleep-timer": await sleepTimer.set(message.value); break;
      }
    }).catch(error => postPanel(port, { type: "panel-result", ...errorResult(error) }));
  });
}

async function setPagePlayback(tabId: number, page?: PagePlayback): Promise<void> {
  if (!page && !pagePlaybackByTab[tabId]) return;
  const next = { ...pagePlaybackByTab };
  const previous = next[tabId];
  if (!page || page.pageTarget !== previous?.pageTarget || page.track.artwork !== previous?.track.artwork) pageThumbnails.delete(tabId);
  if (page) next[tabId] = page;
  else delete next[tabId];
  await chrome.storage.session.set({ pagePlaybackByTab: next });
  pagePlaybackByTab = next;
  // The popup has no progress bar; periodic position-only samples need no reload.
  if (!page || !previous || page.pageTarget !== previous.pageTarget || page.playing !== previous.playing
    || page.activeAt !== previous.activeAt || page.track.artwork !== previous.track.artwork
    || page.media?.available !== previous.media?.available) notifyPopupState();
  if (overlays.size) await sendOverlayState(overlays);
}

function validPageMedia(value: PageMediaState): boolean {
  return value?.available === false || value?.available === true
    && typeof value.playing === "boolean" && typeof value.seekable === "boolean"
    && Number.isFinite(value.position) && value.position >= 0
    && Number.isFinite(value.duration) && value.duration >= 0 && value.position <= value.duration
    && Number.isFinite(value.rate) && value.rate >= 0;
}

async function updatePageMedia(tabId: number, page: PagePlayback, media: PageMediaState): Promise<void> {
  if (!validPageMedia(media) || pagePlaybackByTab[tabId]?.pageTarget !== page.pageTarget) return;
  const playing = media.available ? media.playing : page.playing;
  const activeAt = playing !== page.playing ? pageActivityTime() : page.activeAt;
  const sample: PageMediaSample = media.available
    ? { available: true, playing, position: media.position, duration: media.duration, seekable: media.seekable, rate: media.rate, sampledAt: Date.now() }
    : { available: false, sampledAt: Date.now() };
  // An unchanged paused/unavailable sample doesn't need a session write or broadcast.
  if (page.media && !playing && page.media.available === sample.available
    && (!sample.available || page.media.available && page.media.position === sample.position
      && page.media.duration === sample.duration && page.media.seekable === sample.seekable
      && page.media.playing === sample.playing && page.media.rate === sample.rate)) return;
  await setPagePlayback(tabId, { ...page, playing, activeAt, media: sample });
}

function scheduleRecommendations(): void {
  clearTimeout(recommendationTimer);
  if (!recommendationsEnabled()) return;
  recommendationTimer = setTimeout(() => enqueue(async () => {
    if (!recommendationsEnabled()) return;
    await prunePeers(false);
    await save({ recommendations: recommendationsWithFriends(local.library, Object.values(local.peers), local.friendState) });
  }), 1000);
}

function recommendationsEnabled(): boolean {
  return recommendationsAllowed(local.consent);
}

function profileFromList(tracks: SharedTrack[]): PeerState["profile"] {
  return tasteProfile(tracks.map(({ track, rating }) => ({ track, liked: rating >= 0.8, disliked: rating === 0,
    plays: Math.max(0, Math.round((rating - 0.3) / 0.05)), skips: 0, shared: true, addedAt: 0 })));
}

async function prunePeers(recalculate = true): Promise<void> {
  const peers = expirePeers(local.peers);
  if (peers === local.peers) return;
  const onlinePeerIds = local.onlinePeerIds.filter((id) => Object.hasOwn(peers, id));
  for (const id of Object.keys(local.peers)) if (!Object.hasOwn(peers, id)) nearby.delete(id);
  await save(recalculate
    ? { peers, onlinePeerIds, recommendations: recommendationsWithFriends(local.library, Object.values(peers), local.friendState) }
    : { peers, onlinePeerIds });
}

async function networkStatus(network: LocalData["network"], reason: NetworkChangeReason, error?: unknown, restartWait = false): Promise<void> {
  const globalConnectingSince = network === "online" || !recommendationsEnabled()
    ? undefined : restartWait ? Date.now() : local.globalConnectingSince ?? Date.now();
  const patch = { network, globalConnectingSince };
  if (network !== "online") {
    peerVersions.clear();
    nearby.clear();
    if (local.onlinePeerIds.length || Object.values(local.peers).some((peer) => peer.nearby)) {
      const peers = Object.fromEntries(Object.entries(local.peers).map(([id, peer]) => [id, { ...peer, nearby: false }]));
      await save({ ...patch, peers, onlinePeerIds: [] }, false, reason, error);
      scheduleRecommendations();
      return;
    }
  }
  if (local.network !== network || local.globalConnectingSince !== globalConnectingSince) {
    await save(patch, false, reason, error);
  } else if (network === "error" && networkDiagnostics.enabled) {
    networkDiagnostics.record("status", "error", () => ({ event: "state", status: network, reason, error }));
  }
}

async function findOffscreen(): Promise<chrome.runtime.ExtensionContext | undefined> {
  const [context] = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl] });
  return context;
}

function resetPublish(): void {
  lastPublish = undefined;
  lastFriendPublish = undefined;
}

const aiTaskIds = AI_TASKS.map(({ id }) => id as AiTaskId);

function approvedAiRooms(data: LocalData): string[] {
  const ids = aiTaskIds.map(task => hasAiConsent(data, task) ? resolveAiTarget(data.settings, task)?.roomId : undefined);
  return [...new Set(ids.filter((id): id is string => !!id))];
}

function aiRoomStatus(roomIds: string[], previous?: AiStatus): AiStatus {
  const rooms = Object.fromEntries(roomIds.map(id => [id, (previous?.rooms && Object.hasOwn(previous.rooms, id)
    ? previous.rooms[id] : undefined) ?? { providers: [], roomStatus: "connecting" as const }]));
  const first = rooms[roomIds[0]];
  return { ...previous, rooms, providers: first?.providers ?? [], roomStatus: first?.roomStatus };
}

async function saveOffscreenRecovery(recovery: OffscreenRecovery | undefined): Promise<void> {
  offscreenRecovery = recovery;
  // MV3 worker suspension must not reset the document's retry budget.
  await chrome.storage.session.set({ offscreenRecovery: recovery ?? null });
}

async function armOffscreenRetry(): Promise<void> {
  if (!offscreenRecovery) return;
  const { attempts, retryAt, ready } = offscreenRecovery;
  if (!ready && attempts >= MAX_OFFSCREEN_ATTEMPTS) return;
  const when = ready ? ready.at + OFFSCREEN_STABLE_MS : retryAt;
  const alarm = await chrome.alarms.get(offscreenRetryAlarm);
  if (alarm?.scheduledTime !== when) await chrome.alarms.create(offscreenRetryAlarm, { when });
}

async function recordOffscreenAttempt(): Promise<void> {
  const attempts = offscreenRecovery?.attempts ?? 0;
  const retryAt = Date.now() + connectionRetryDelay(attempts, 30_000);
  await saveOffscreenRecovery({ attempts: attempts + 1, retryAt });
}

async function syncOffscreen(stopSharingOnFailure = false, manual = false): Promise<void> {
  if (!local.consent) {
    if (offscreenRecovery) {
      await chrome.alarms.clear(offscreenRetryAlarm);
      await saveOffscreenRecovery(undefined);
    }
    if (await findOffscreen()) await chrome.offscreen.closeDocument();
    offscreenContext = undefined;
    resetPublish();
    await listen.reset();
    await globalAiCatalog.clear();
    await player.preview.stop();
    return;
  }
  const now = Date.now();
  if (manual && offscreenRecovery && offscreenRecovery.attempts >= MAX_OFFSCREEN_ATTEMPTS && now >= offscreenRecovery.retryAt) {
    await saveOffscreenRecovery(undefined);
  }
  let blocked = offscreenRecovery !== undefined &&
    (offscreenRecovery.attempts >= MAX_OFFSCREEN_ATTEMPTS || now < offscreenRecovery.retryAt);
  if (blocked && !offscreenRecovery?.ready && !stopSharingOnFailure) {
    await armOffscreenRetry();
    return;
  }
  let creationAttempted = false;
  try {
    let context = await findOffscreen();
    const ready = offscreenRecovery?.ready;
    // An acknowledgement can arrive just before a replacement document disappears.
    if (ready && context?.contextId === ready.contextId && now - ready.at >= OFFSCREEN_STABLE_MS) {
      await chrome.alarms.clear(offscreenRetryAlarm);
      await saveOffscreenRecovery(undefined);
      blocked = false;
    }
    if (!context) {
      offscreenContext = undefined;
      resetPublish();
      // The room lived in the document that is gone.
      await listen.reset();
      await globalAiCatalog.clear();
      await player.preview.stop();
      if (local.friendState.friends.some(friend => friend.online) || local.friendState.listenInvites) {
        const { listenInvites: _invites, ...friendState } = local.friendState;
        await save({ friendState: { ...friendState, friends: friendState.friends.map(friend => ({ ...friend, online: false })) } });
      }
      if (blocked && offscreenRecovery) {
        await saveOffscreenRecovery({ attempts: offscreenRecovery.attempts, retryAt: offscreenRecovery.retryAt });
        await armOffscreenRetry();
        await networkStatus("error", "offscreen-sync-failed");
        return;
      }
      if (recommendationsEnabled()) await networkStatus("connecting", "offscreen-start", undefined, true);
      const rooms = approvedAiRooms(local);
      if (rooms.length) await save({ aiStatus: aiRoomStatus(rooms) });
      creationAttempted = true;
      await recordOffscreenAttempt();
      await armOffscreenRetry();
      await chrome.offscreen.createDocument({
        url: "offscreen.html", reasons: [chrome.offscreen.Reason.WEB_RTC],
        justification: "Maintain peer connections for sharing and vault synchronization via WebRTC",
      });
      context = await findOffscreen();
      if (!context) throw new AppError("errPeerInitFailed");
    }
    if (offscreenContext && offscreenContext.contextId !== context.contextId) {
      resetPublish();
      await globalAiCatalog.clear();
      await player.preview.stop();
    }
    offscreenContext = context;
    await publish();
    await publishFriends().catch(() => {});
    if (offscreenRecovery) {
      if (offscreenRecovery.ready?.contextId !== context.contextId) {
        await saveOffscreenRecovery({ ...offscreenRecovery, ready: { contextId: context.contextId, at: Date.now() } });
      }
      await armOffscreenRetry();
    }
  } catch (error) {
    if (!creationAttempted && !blocked) await recordOffscreenAttempt();
    else if (offscreenRecovery?.ready) {
      await saveOffscreenRecovery({ attempts: offscreenRecovery.attempts, retryAt: offscreenRecovery.retryAt });
    }
    await armOffscreenRetry();
    if (stopSharingOnFailure && await findOffscreen()) {
      await chrome.offscreen.closeDocument();
      offscreenContext = undefined;
      resetPublish();
      await globalAiCatalog.clear();
      await player.preview.stop();
    }
    await networkStatus("error", "offscreen-sync-failed", error);
  }
}

async function trackDigest(tracks: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tracks));
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}

async function publish(): Promise<void> {
  if (!local.consent) return;
  if (!local.nodeId) {
    local.nodeId = crypto.randomUUID();
    await chrome.storage.session.set({ nodeId: local.nodeId });
  }
  const share = local.consent.global === "share";
  const publicLibrary = share ? publicMusicLibrary(local.library).map(entry => ({
    ...entry,
    track: { ...entry.track, tags: entry.track.tags.filter(tag => entry.listenerTags?.includes(tag)) },
  })) : [];
  let revision = local.publishRevision;
  const selected = share ? selectSharedEntries(publicLibrary, revision?.trackIds) : [];
  const tracks = selected
    .map((entry) => {
      const { durationSec: _duration, spotifyId: _spotifyId, ...track } = toWireTrack(entry.track);
      if (track.id.startsWith("sp:")) track.id = `yt:${track.youtubeId}`;
      return { track, rating: entryRating(entry) };
    });
  if (share) {
    const digest = await trackDigest(JSON.stringify(tracks));
    if (revision?.digest !== digest) {
      revision = { digest, rev: Math.max(Date.now(), (revision?.rev ?? 0) + 1),
        trackIds: selected.map(entry => entry.track.id) };
      await save({ publishRevision: revision });
    } else if (!revision.trackIds) {
      revision = { ...revision, trackIds: selected.map(entry => entry.track.id) };
      await save({ publishRevision: revision });
    }
  }
  const message: PublishMessage = {
    target: "offscreen", type: "publish", nodeId: local.nodeId!,
    global: local.consent.global, profile: tasteProfile(publicLibrary), rev: share ? revision!.rev : 0, tracks,
    ...(share ? { globalAiSongs: Object.values(local.aiSongs?.items ?? {})
      .filter(song => !song.source && song.globalShare === true && song.bytes <= MAX_GLOBAL_AI_SONG_BYTES)
      .map(({ id, partId, title, mime, bytes, durationSec, globalShare }) => ({ id, partId, title, mime, bytes, durationSec, globalShare })) } : {}),
    aiRoomIds: approvedAiRooms(local),
    ...(networkDiagnostics.enabled ? { diagnosticsEnabled: true } : {}),
  };
  const serialized = JSON.stringify(message);
  if (lastPublish === serialized) return;
  const response: { ok?: boolean } | undefined = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new AppError("errPeerSyncFailed");
  lastPublish = serialized;
}

async function publishFriends(force = false): Promise<void> {
  if (!local.consent || !local.nodeId || !local.friendState.friends.length) return;
  const tracks = friendShare(local.library);
  let revision = local.friendPublishRevision;
  if (!tracks.length && !revision) return;
  const digest = await trackDigest(JSON.stringify(tracks));
  if (revision?.digest !== digest) {
    revision = { digest, rev: Math.max(Date.now(), (revision?.rev ?? 0) + 1) };
    await save({ friendPublishRevision: revision });
  }
  if (!force && lastFriendPublish === revision.rev) return;
  const message: FriendOffscreenRequest = { target: "offscreen", type: "friend-publish", nodeId: local.nodeId!, rev: revision.rev, tracks };
  const response: DashboardResult | undefined = await chrome.runtime.sendMessage(message);
  if (response?.ok) lastFriendPublish = revision.rev;
}

async function initialize(): Promise<void> {
  local = await readLocal({ migrateOverlayUi: true, migratePlaybackTarget: true, migratePeers: true, migrateAi: true });
  await diagnosticsReady;
  if (networkDiagnostics.enabled) {
    networkDiagnostics.record("status", "info", () => ({ event: "state", status: local.network, reason: "worker-start" }));
  }
  await globalAiCatalog.initialize();
  // A build without Spotify never keeps tokens from an earlier Spotify-enabled build.
  if (!isSpotifyEnabled() && local.spotifyAuth) local = { ...local, spotifyAuth: undefined };
  await persistLocalPatch({ spotifyAuth: local.spotifyAuth });
  const spotifySession = await chrome.storage.session.get<{ spotifyError?: string }>(["spotifyError"]);
  spotifyError = typeof spotifySession.spotifyError === "string" ? spotifyLoginError(new Error(spotifySession.spotifyError)) : undefined;
  await persistLocalPatch({ mixStore: local.mixStore });
  await expireTombstones();
  await listeningLog.prune();
  await overlayTabs.load();
  const session = await chrome.storage.session.get<{
    pagePlaybackByTab?: typeof pagePlaybackByTab; nodeId?: string; offscreenRecovery?: OffscreenRecovery | null;
  }>(["pagePlaybackByTab", "nodeId", "offscreenRecovery"]);
  offscreenRecovery = session.offscreenRecovery ?? undefined;
  local.nodeId = session.nodeId;
  await chrome.storage.local.remove(["nodeId"]);
  const migration = anonymousShareMigration(local);
  if (migration) await save({ ...migration, peers: local.peers, recommendations: local.recommendations });
  pagePlaybackByTab = local.consent?.autoImport ? session.pagePlaybackByTab ?? {} : {};
  for (const page of Object.values(pagePlaybackByTab)) {
    if (page && !page.pageTarget) {
      page.pageTarget = crypto.randomUUID();
      if (page.playing) page.activeAt = pageActivityTime();
    }
  }
  if (!local.consent?.autoImport && session.pagePlaybackByTab) await chrome.storage.session.remove(["pagePlaybackByTab"]);
  if (local.consent?.allSites) await save({ consent: { ...local.consent, allSites: false } });
  if (local.aiStatus?.running || local.aiStatus?.tagging?.state === "running") {
    await save({ aiStatus: { ...local.aiStatus, running: false,
      ...(local.aiStatus.tagging?.state === "running" ? { tagging: { ...local.aiStatus.tagging, state: "cancelled" } } : {}) } });
  }
  const alarm = await chrome.alarms.get(peerExpiryAlarm);
  if (alarm?.periodInMinutes !== 60) await chrome.alarms.create(peerExpiryAlarm, { periodInMinutes: 60 });
  const metadataTick = await chrome.alarms.get(metadataAlarm);
  if (metadataTick?.periodInMinutes !== 1) await chrome.alarms.create(metadataAlarm, { periodInMinutes: 1 });
  if (local.consent?.global === "share") {
    for (const peer of Object.values(local.peers)) if (peer.nearby && local.onlinePeerIds.includes(peer.id)) nearby.add(peer.id);
  }
  await prunePeers();
  await listen.initialize();
  await player.initialize();
  await sleepTimer.initialize();
  await syncOffscreen();
  await player.preview.discardPreviousWorkerPreview();
  scheduleRecommendations();
  scheduleMetadataBatch(true);
}

async function expireTombstones(): Promise<void> {
  const library = pruneLibraryTombstones(local.libraryDeleted ?? {}, local.libraryPrunedBefore);
  if (library.deleted !== local.libraryDeleted) {
    await save({ libraryDeleted: library.deleted, libraryPrunedBefore: library.prunedBefore });
  }
  const pruned = prunePlaylistTombstones(local.playlists);
  if (pruned !== local.playlists) await save({ playlists: pruned });
  if (local.mixStore) {
    const mixes = pruneMixTombstones(local.mixStore);
    if (mixes !== local.mixStore) await save({ mixStore: mixes });
  }
}

function guardedFetch(signal: AbortSignal, isCurrent: () => boolean): typeof fetch {
  return async (resource, init) => {
    if (!isCurrent()) throw new DOMException("Request cancelled", "AbortError");
    return fetch(resource, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
  };
}

function requestMetadata(signal: AbortSignal, isCurrent: () => boolean) {
  return {
    ...(metadataDeps ??= createMetadataDeps()),
    fetchImpl: guardedFetch(signal, isCurrent),
    storage: {
      get: (key: string) => chrome.storage.local.get(key),
      set: (values: Record<string, unknown>) => run(async () => {
        if (isCurrent()) await chrome.storage.local.set(values);
      }),
    },
  };
}

function cancelMetadata(): void {
  metadataRequests.abort();
  metadataRequests = new AbortController();
  metadataDeps = undefined;
  metadataPending = Promise.resolve();
  metadataJobs.clear();
  creditJobs.clear();
  metadataAttempts.clear();
  libraryAddSubmissions.clear();
  metadataBatchRunning = undefined;
  metadataBatchRequested = false;
  metadataRetryRequested = false;
}

function metadataAllowed(entry: LocalLibraryEntry): boolean {
  return !isAiSongTrack(entry.track) && (entry.metadataPermission === "manual"
    || (entry.metadataPermission === "explicit" && !!local.consent)
    || (entry.metadataPermission === "auto" && local.consent?.autoImport === true));
}

function entryJobKey(entry: LibraryEntry): string {
  return JSON.stringify([entry.addedAt, entry.track.id]);
}

function entryKeys(entry: LibraryEntry): string[] {
  return isAiSongTrack(entry.track) ? [entry.track.id] : [...trackKeys(entry.track), ...(entry.aliasKeys ?? [])];
}

function mergeAliasKeys(...keys: string[][]): string[] {
  const all = [...new Set(keys.flat())];
  const kept = all.slice(0, 16);
  // Spotify provenance (sp: keys) must survive the cap, otherwise a merged row could lose its restriction.
  const spotify = all.find(key => key.startsWith("sp:"));
  if (spotify && !kept.some(key => key.startsWith("sp:"))) kept[kept.length - 1] = spotify;
  return kept;
}

function findCurrentEntry(entry: LibraryEntry): LocalLibraryEntry | undefined {
  const exact = local.library.find((item) => item.addedAt === entry.addedAt && item.track.id === entry.track.id);
  if (exact) return exact;
  const keys = new Set(entryKeys(entry));
  return local.library.find((item) => item.addedAt === entry.addedAt
    && entryKeys(item).some((key) => keys.has(key)));
}

function metadataDuplicates(current: LibraryEntry, track: Track): LibraryEntry[] {
  const keys = new Set([...entryKeys(current), ...trackKeys(track)]);
  const matches = new Set<LibraryEntry>();
  const candidates = local.library.filter((item) => item !== current)
    .map((item) => ({ item, keys: entryKeys(item) }));
  let size: number;
  do {
    size = matches.size;
    for (const candidate of candidates) {
      if (matches.has(candidate.item) || !candidate.keys.some((key) => keys.has(key))) continue;
      matches.add(candidate.item);
      for (const key of candidate.keys) keys.add(key);
    }
  } while (matches.size !== size);
  return candidates.map(({ item }) => item).filter((item) => matches.has(item)).sort((a, b) => a.addedAt - b.addedAt);
}

async function applyMetadata(
  entry: LibraryEntry, enriched: Track, complete: boolean,
  ai?: AiEnrichment,
): Promise<void> {
  const current = findCurrentEntry(entry);
  if (!current) return;
  const tags = enriched.tags.filter((tag) => !entry.track.tags.includes(tag));
  // Keep suggested tags near the front without dropping local tags.
  const aiTags = ai && "tags" in ai ? ai.tags : undefined;
  const mergedTags = aiTags ? [...current.track.tags.slice(0, 12 - aiTags.length), ...aiTags, ...current.track.tags]
    : [...current.track.tags, ...tags];
  const resolved = current.track.youtubeId;
  const track: Track = {
    ...current.track,
    id: resolved ? `yt:${resolved}` : current.track.id,
    youtubeId: resolved,
    title: enriched.title !== entry.track.title ? enriched.title.trim().slice(0, 200) || current.track.title : current.track.title,
    artist: enriched.artist !== entry.track.artist ? enriched.artist.trim().slice(0, 120) || current.track.artist : current.track.artist,
    durationSec: enriched.durationSec !== entry.track.durationSec ? enriched.durationSec : current.track.durationSec,
    ...(enriched.album && !current.track.album ? { album: enriched.album } : {}),
    tags: normalizeTags(mergedTags, ai ? Infinity : Math.max(24, current.track.tags.length)),
  };
  const duplicates = metadataDuplicates(current, track);
  const removed = new Set([current, ...duplicates]);
  const first = local.library.filter((item) => removed.has(item))
    .reduce((earlier, item) => earlier.addedAt <= item.addedAt ? earlier : item);
  const updated: LibraryEntry = {
    ...current, track,
    metaCheckedAt: complete ? Date.now() : current.metaCheckedAt,
  };
  if (ai && "checkedAt" in ai) updated.aiCheckedAt = ai.checkedAt;
  if (ai && "nameProposal" in ai && ai.nameProposal !== undefined && current.aiTitleFallback) {
    if (ai.nameProposal) updated.aiNameLookup = { ...ai.nameProposal, failures: 0, retryAt: 0 };
    else updated.aiNameCheckedAt = "checkedAt" in ai ? ai.checkedAt : Date.now();
  }
  if (ai && "nameCheckedAt" in ai) {
    updated.aiNameCheckedAt = ai.nameCheckedAt;
    delete updated.aiNameLookup;
  }
  if (track.title !== current.track.title || track.artist !== current.track.artist || (ai && "name" in ai && ai.name)) {
    delete updated.aiTitleFallback;
    delete updated.aiNameLookup;
    delete updated.aiVideoSource;
  }
  const existingVideo = duplicates.length
    ? [first, ...duplicates, current].find((item) => item.track.youtubeId)
    : undefined;
  if (existingVideo?.track.youtubeId) {
    track.youtubeId = existingVideo.track.youtubeId;
    track.id = `yt:${track.youtubeId}`;
    if (!track.artwork || (resolved && track.artwork === youtubeThumbnail(resolved))) {
      track.artwork = existingVideo.track.artwork ?? youtubeThumbnail(track.youtubeId);
    }
  }
  for (const duplicate of duplicates) {
    if (duplicate.userYouTubeId && duplicate.userYouTubeId === track.youtubeId) {
      updated.userYouTubeId = duplicate.userYouTubeId;
    }
    updated.liked ||= duplicate.liked;
    updated.disliked ||= duplicate.disliked;
    updated.shared ||= duplicate.shared;
    if (duplicate.friendHidden) updated.friendHidden = true;
    updated.plays += duplicate.plays;
    updated.skips += duplicate.skips;
    if (duplicate.lastPlayedAt !== undefined) {
      updated.lastPlayedAt = Math.max(updated.lastPlayedAt ?? duplicate.lastPlayedAt, duplicate.lastPlayedAt);
    }
    track.spotifyId ??= duplicate.track.spotifyId;
    track.artwork ??= duplicate.track.artwork;
    track.durationSec ??= duplicate.track.durationSec;
    if (!track.album && duplicate.track.album) track.album = duplicate.track.album;
    if (duplicate.aiCheckedAt !== undefined) updated.aiCheckedAt ??= duplicate.aiCheckedAt;
  }
  delete updated.youtubeLookup;
  if (duplicates.length) {
    updated.disliked &&= !updated.liked;
    updated.addedAt = first.addedAt;
    updated.source = first.source;
    if (!track.youtubeId) track.id = first.track.id;
    track.tags = normalizeTags([...mergedTags, ...duplicates.flatMap((item) => item.track.tags)], Infinity);
    const listenerTags = new Set([current, ...duplicates].flatMap(item => item.listenerTags ?? []));
    if (listenerTags.size) updated.listenerTags = track.tags.filter(tag => listenerTags.has(tag));
  }
  updated.aliasKeys = mergeAliasKeys(
    current.aliasKeys ?? [], trackKeys(current.track),
    ...duplicates.map((item) => [...(item.aliasKeys ?? []), ...trackKeys(item.track)]), trackKeys(track),
  );
  const library = local.library.flatMap((item) => item === first ? [updated] : removed.has(item) ? [] : [item]);
  await player.updateLibraryTrack(library, current.track, track, duplicates.map((item) => item.track));
}

function enrichEntry(entry: LocalLibraryEntry, generation: number, signal: AbortSignal, force = false): Promise<void> {
  const key = `${generation}:${entryJobKey(entry)}`;
  const existing = metadataJobs.get(key);
  if (existing) return existing;
  const eligibleEntry = () => {
    if (signal.aborted || generation !== dataGeneration) return;
    const current = findCurrentEntry(entry);
    if (current && metadataAllowed(current)) return current;
  };
  const isCurrent = () => eligibleEntry() !== undefined;
  const job = metadataPending.then(async () => {
    const current = await run(async () => eligibleEntry());
    if (!current) return;
    const now = Date.now();
    const checkMetadata = force || current.metaCheckedAt === undefined;
    if (!checkMetadata) return;
    metadataAttempts.set(entryJobKey(current), now);
    const { track } = current;
    let enriched = track;
    let failure: MetadataError | undefined;
    try {
      enriched = await enrichKeyless(track, requestMetadata(signal, isCurrent));
    } catch (error) {
      if (!(error instanceof MetadataError)) throw error;
      failure = error;
      enriched = error.partial ?? track;
    }
    if (!isCurrent()) return;
    if (!failure || enriched !== track) {
      await run(async () => {
        if (isCurrent()) await applyMetadata(current, enriched, !failure);
      });
    }
    if (!signal.aborted && failure) throw failure;
  }).finally(() => {
    if (metadataJobs.get(key) === job) metadataJobs.delete(key);
  });
  metadataJobs.set(key, job);
  metadataPending = job.catch(() => undefined);
  return job;
}

/** Credits are sent to MusicBrainz only after setup or for a manually added track, and never for an AI song. */
function creditsAllowed(entry: LocalLibraryEntry): boolean {
  return !isAiSongTrack(entry.track) && (!!local.consent || entry.metadataPermission === "manual");
}

/** Returns cached credits without a request, or looks them up once. Must not be called inside run(). */
function loadCredits(entry: LocalLibraryEntry, generation: number, signal: AbortSignal): Promise<{ credits: TrackCredits; complete: boolean }> {
  const key = `${generation}:${entry.track.id}`;
  const existing = creditJobs.get(key);
  if (existing) return existing;
  const isCurrent = () => {
    if (signal.aborted || generation !== dataGeneration) return false;
    const current = findCurrentEntry(entry);
    return !!current && creditsAllowed(current);
  };
  const deps = requestMetadata(signal, isCurrent);
  const job = (async () => {
    const cached = await readCachedCredits(entry.track, deps);
    if (cached) return { credits: cached, complete: true };
    const credits = await fetchTrackCredits(entry.track, deps);
    if (!isCurrent()) throw new AppError("errCreditsFailed");
    return { credits, complete: await readCachedCredits(entry.track, deps) !== undefined };
  })().finally(() => {
    if (creditJobs.get(key) === job) creditJobs.delete(key);
  });
  creditJobs.set(key, job);
  return job;
}

async function trackCredits(trackId: unknown, cachedOnly: boolean): Promise<TrackCreditsResult> {
  const found = await run(async () => {
    const entry = typeof trackId === "string" ? local.library.find(item => item.track.id === trackId) : undefined;
    if (!entry) throw new AppError("errCreditsFailed");
    if (isAiSongTrack(entry.track)) return;
    if (!creditsAllowed(entry)) throw new AppError("errEnrichSetupRequired");
    return { entry, generation: dataGeneration, signal: metadataRequests.signal };
  });
  if (!found) return { ok: true, credits: [], complete: true };
  if (cachedOnly) {
    // A lookup already running (started by "Fill in track info") is shared; no new lookup is started.
    const running = creditJobs.get(`${found.generation}:${found.entry.track.id}`);
    if (running) return running.then(result => ({ ok: true as const, ...result }), () => ({ ok: true as const, credits: [], complete: false }));
    const credits = await readCachedCredits(found.entry.track, requestMetadata(found.signal, () => false));
    return { ok: true, credits: credits ?? [], complete: credits !== undefined };
  }
  try {
    return { ok: true, ...await loadCredits(found.entry, found.generation, found.signal) };
  } catch {
    throw new AppError("errCreditsFailed");
  }
}

function scheduleMetadataBatch(retry = false): void {
  metadataBatchRequested = true;
  metadataRetryRequested ||= retry;
  if (metadataBatchRunning) return;
  const signal = metadataRequests.signal;
  metadataBatchRunning = signal;
  void (async () => {
    while (!signal.aborted && metadataBatchRequested) {
      metadataBatchRequested = false;
      const retryFailed = metadataRetryRequested;
      metadataRetryRequested = false;
      const { entries, generation } = await run(async () => {
        if (signal.aborted) return { entries: [], generation: dataGeneration };
        const unchecked = local.library.filter((entry) => metadataAllowed(entry)
          && entry.metaCheckedAt === undefined);
        const keys = new Set(unchecked.map(entryJobKey));
        for (const key of metadataAttempts.keys()) if (!keys.has(key)) metadataAttempts.delete(key);
        for (const key of libraryAddSubmissions.keys()) if (!keys.has(key)) libraryAddSubmissions.delete(key);
        const attempt = (entry: LibraryEntry) => metadataAttempts.get(entryJobKey(entry)) ?? -1;
        const entries = unchecked.filter((entry) => retryFailed || attempt(entry) === -1)
          .sort((a, b) => attempt(a) - attempt(b)).slice(0, metadataBatchSize);
        return { entries, generation: dataGeneration };
      });
      for (const entry of entries) {
        if (signal.aborted) break;
        const key = entryJobKey(entry);
        const submissionId = libraryAddSubmissions.get(key);
        libraryAddSubmissions.delete(key);
        await enrichEntry(entry, generation, signal).catch(() => {
          if (submissionId && !signal.aborted) {
            void chrome.runtime.sendMessage({ type: "library-add-details-failed", submissionId } satisfies LibraryAddDetailsFailure).catch(() => {});
          }
        });
      }
    }
  })().catch(() => {}).finally(() => {
    if (metadataBatchRunning !== signal) return;
    metadataBatchRunning = undefined;
    if (metadataBatchRequested) scheduleMetadataBatch();
    else {
      const manual = manualTaggingRequested;
      manualTaggingRequested = false;
      aiQueue.schedule(manual);
    }
  });
}

async function handleOffscreen(event: OffscreenEvent, documentId?: string): Promise<void> {
  if (!local.consent) return;
  if (documentId && offscreenContext?.documentId && documentId !== offscreenContext.documentId) return;
  if (event.nodeId && event.nodeId !== local.nodeId) return;
  if (event.type === "peer-version") {
    if (local.consent.global !== "off" && event.id !== local.nodeId) peerVersions.record(event.id, event.version);
    return;
  }
  if (event.type === "peer-hello" || event.type === "peer-left") peerVersions.remove(event.id);
  if (event.type === "global-ai-catalog") {
    if (local.consent.global !== "off") globalAiCatalog.replace(event.songs);
    return;
  }
  if (event.type === "offscreen-ready") {
    await syncOffscreen();
    return;
  }
  if (event.type === "listen-view") {
    await listen.receive(event.view, event.sync);
    return;
  }
  if (event.type === "listen-propose") {
    await listen.proposed(event.action);
    return;
  }
  if (event.type === "offscreen-identity") {
    if (typeof event.did === "string" && isEd25519DidKey(event.did) && event.did !== local.did) await save({ did: event.did });
    return;
  }
  if (event.type === "friend-status") {
    if (["starting", "ready", "error", "unavailable"].includes(event.status)) await save({ friendStatus: event.status });
    return;
  }
  if (event.type === "friend-state") {
    const previous = local.friendState;
    const state = event.state;
    if (JSON.stringify(previous) === JSON.stringify(state)) return;
    const recommendationInput = (item: typeof state) => JSON.stringify({
      friends: item.friends.map(({ did, name }) => ({ did, name })), libraries: item.libraries,
    });
    const recommendations = !recommendationsEnabled() || recommendationInput(previous) === recommendationInput(state)
      ? local.recommendations : recommendationsWithFriends(local.library, Object.values(local.peers), state);
    await save({ friendState: state, recommendations });
    if (state.friends.length > previous.friends.length) await publishFriends(true);
    return;
  }
  if (event.type === "ai-providers") {
    const roomIds = approvedAiRooms(local);
    if (!roomIds.includes(event.roomId)) return;
    const status = local.aiStatus;
    const previous = status?.rooms && Object.hasOwn(status.rooms, event.roomId) ? status.rooms[event.roomId] : undefined;
    const becameAvailable = event.roomStatus === "online" && event.providers.length &&
      (previous?.roomStatus !== "online" || !previous.providers.length);
    if (previous?.roomStatus === event.roomStatus && JSON.stringify(previous.providers) === JSON.stringify(event.providers)) return;
    await save({ aiStatus: aiRoomStatus(roomIds, { ...status, providers: status?.providers ?? [], rooms: {
      ...status?.rooms, [event.roomId]: { providers: event.providers, roomStatus: event.roomStatus },
    } }) });
    if (becameAvailable) aiQueue.schedule();
    return;
  }
  if (!recommendationsEnabled()) return;
  await prunePeers();
  if (event.type === "net-status") {
    await networkStatus(event.status, event.reason ?? "offscreen-reported");
    return;
  }
  const { id } = event;
  if (!id || id === local.nodeId) return;
  const peer = Object.hasOwn(local.peers, id) ? local.peers[id] : undefined;
  const online = new Set(local.onlinePeerIds);
  let recalculate = true;
  if (event.type === "peer-aoi") {
    if (local.consent.global !== "share") return;
    if (event.nearby) nearby.add(id);
    else nearby.delete(id);
    if (!peer || !online.has(id) || peer.nearby === event.nearby) return;
    await save({ peers: { ...local.peers, [id]: { ...peer, nearby: event.nearby, lastSeen: Date.now() } } });
  } else if (event.type === "peer-hello") {
    const name = anonymousPeerName(id);
    const profile = local.consent.global === "share" ? event.profile : peer?.profile ?? profileFromList([]);
    recalculate = !peer || !online.has(id) || peer.name !== name || peer.nearby !== nearby.has(id)
      || JSON.stringify(peer.profile) !== JSON.stringify(profile);
    online.add(id);
    await save({
      peers: {
        ...local.peers,
        [id]: { id, name, profile, tracks: peer?.tracks ?? [], lastSeen: Date.now(), nearby: nearby.has(id) },
      },
      onlinePeerIds: [...online],
    });
  } else if (event.type === "peer-list") {
    if (!online.has(id) || !peer) return;
    recalculate = JSON.stringify(peer.tracks) !== JSON.stringify(event.tracks);
    const profile = local.consent.global === "receive" ? profileFromList(event.tracks) : peer.profile;
    await save({ peers: { ...local.peers, [id]: { ...peer, profile, tracks: event.tracks, lastSeen: Date.now() } } });
  } else {
    nearby.delete(id);
    if (!online.delete(id) || !peer) return;
    await save({
      peers: { ...local.peers, [id]: { ...peer, nearby: false, lastSeen: Date.now() } },
      onlinePeerIds: [...online],
    });
  }
  if (recalculate) scheduleRecommendations();
}

interface LibraryAddOptions {
  liked?: boolean;
  aiVideoSource?: LibraryEntry["aiVideoSource"];
  userYouTubeId?: string;
  listenerTags?: string[];
  submissionId?: string;
  /** The track comes from a dashboard card: received friend/recommendation tracks are not shared by default. */
  fromCard?: boolean;
}

function addEntries(tracks: Track[], { liked = false, aiVideoSource, userYouTubeId, listenerTags = [], fromCard = false }: LibraryAddOptions): LibraryEntry[] {
  const library = [...local.library];
  const index = new Map<string, number>();
  const indexLibrary = () => {
    index.clear();
    library.forEach((entry, at) => {
      for (const key of entryKeys(entry)) if (!index.has(key)) index.set(key, at);
    });
  };
  indexLibrary();
  for (const incoming of tracks) {
    const track = listenerTags.length ? { ...incoming, tags: normalizeTags([...listenerTags, ...incoming.tags]) } : incoming;
    const at = trackKeys(track).map((key) => index.get(key)).find((value) => value !== undefined);
    if (at !== undefined) {
      const entry = library[at];
      const knownTags = new Set([...(entry.listenerTags ?? []), ...listenerTags]);
      const tags = normalizeTags([...entry.track.tags, ...track.tags], Math.max(24, entry.track.tags.length));
      const spotifyId = entry.track.spotifyId ?? track.spotifyId;
      const youtubeId = entry.track.youtubeId ?? track.youtubeId;
      const nextTrack = { ...entry.track, tags, spotifyId, youtubeId, id: youtubeId ? `yt:${youtubeId}` : entry.track.id,
        ...(track.album && !entry.track.album ? { album: track.album } : {}) };
      const aliasKeys = mergeAliasKeys(entry.aliasKeys ?? [], trackKeys(entry.track), trackKeys(track), trackKeys(nextTrack));
      library[at] = { ...entry, track: nextTrack, aliasKeys, liked: liked || entry.liked, disliked: entry.disliked && !liked,
        ...(knownTags.size ? { listenerTags: tags.filter(tag => knownTags.has(tag)) } : {}),
        ...(userYouTubeId && userYouTubeId === youtubeId ? { userYouTubeId } : {}) };
      const nextKeys = entryKeys(library[at]);
      if (entryKeys(entry).some((key) => !nextKeys.includes(key))) indexLibrary();
      else for (const key of nextKeys) if (!index.has(key)) index.set(key, at);
    } else {
      for (const key of trackKeys(track)) if (!index.has(key)) index.set(key, library.length);
      library.push({ track, aliasKeys: mergeAliasKeys(trackKeys(track)), liked, disliked: false,
        shared: fromCard ? defaultShared(track, local) : local.settings.shareByDefault, plays: 0, skips: 0, addedAt: Date.now(),
        ...(listenerTags.length ? { listenerTags } : {}),
        ...(userYouTubeId && userYouTubeId === track.youtubeId ? { userYouTubeId } : {}),
        ...(aiVideoSource ? { aiTitleFallback: true, aiVideoSource: { ...aiVideoSource, durationSec: track.durationSec } } : {}) });
    }
  }
  return library;
}

async function addCurrent(tabId: number): Promise<boolean> {
  const generation = await run(async () => {
    if (tabId === player.tabId) throw new AppError("errYouTubeNotOtherTab");
    return dataGeneration;
  });
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url ? new URL(tab.url) : undefined;
  const videoId = url?.pathname === "/watch" ? parseYouTubeUrl(url.href) : undefined;
  if (!videoId) throw new AppError("errYouTubeWatchRequired");
  const video = await fetchYouTubeTrack(videoId);
  const track = sanitizeTrack(video);
  if (!track) throw new AppError("errVideoInfoFailed");
  return Boolean(await saveAddedTracks([track], generation, { aiVideoSource: video.aiVideoSource, userYouTubeId: videoId }));
}

async function saveAddedTracks(tracks: Track[], generation: number, options: LibraryAddOptions = {}): Promise<string | undefined> {
  return run(async () => {
    if (generation !== dataGeneration) throw new AppError("errLibraryResetRetry");
    const library = addEntries(tracks, options);
    const added = library.slice(local.library.length);
    const duplicate = added.length === 0 ? findEntryByKeys(tracks[0], library) : undefined;
    await saveManualEntries(library, options.submissionId);
    return duplicate?.track.id;
  });
}

async function saveManualEntries(library: LibraryEntry[], submissionId?: string): Promise<void> {
  // New entries are appended by the add paths. A duplicate keeps its existing permission.
  const entries: LocalLibraryEntry[] = library.map((entry, index) =>
    index < local.library.length ? entry : { ...entry, metadataPermission: "manual" });
  const added = submissionId ? entries.slice(local.library.length) : [];
  await save({ library: entries });
  if (submissionId) {
    for (const entry of added) libraryAddSubmissions.set(entryJobKey(entry), submissionId);
  }
  scheduleMetadataBatch();
}

function findEntryByKeys(track: Track, library: LibraryEntry[]): LibraryEntry | undefined {
  for (const key of trackKeys(track)) {
    const entry = library.find((item) => entryKeys(item).includes(key));
    if (entry) return entry;
  }
}

function findListenedEntry(track: Track): LibraryEntry | undefined {
  return findEntryByKeys(track, local.library) ?? local.library.find((entry) =>
    normalizeTag(track.title) === normalizeTag(entry.track.title) && normalizeTag(track.artist) === normalizeTag(entry.track.artist));
}

function newListenedEntry(track: Track, source: string, now: number): LibraryEntry {
  const usedIds = new Set(local.library.map(({ track }) => track.id));
  let id = track.id;
  for (let suffix = 2; usedIds.has(id); suffix++) id = `${track.id}:${suffix}`;
  return {
    track: { ...track, id }, aliasKeys: mergeAliasKeys(trackKeys(track)), source, liked: false, disliked: false, plays: 0, skips: 0,
    shared: local.settings.shareByDefault, addedAt: now,
  };
}

async function addPageTrack(receiver: PageReceiver, liked?: boolean, pageTarget?: string): Promise<boolean> {
  const page = pageTarget !== undefined ? (await requireSelectedPage(receiver, pageTarget)).page
    : receiver.kind === "overlay" ? pagePlaybackForOverlay(receiver.sender, receiver.sender?.tab?.id) : undefined;
  if (!page) throw new AppError("errPageTrackNotFound");
  const existing = findListenedEntry(page.track);
  if (!existing) {
    await saveManualEntries([...local.library, { ...newListenedEntry(page.track, page.site, Date.now()), liked: liked === true }]);
    return false;
  }
  const spotifyId = existing.track.spotifyId ?? page.track.spotifyId;
  const artwork = existing.track.artwork ?? page.track.artwork;
  const album = existing.track.album ?? page.track.album;
  // A title/artist match can be an AI or local song, which keeps its own identity.
  const youtubeId = isAiSongTrack(existing.track) ? existing.track.youtubeId
    : existing.track.youtubeId ?? page.track.youtubeId;
  const linked = youtubeId !== existing.track.youtubeId;
  const track = !linked && spotifyId === existing.track.spotifyId && artwork === existing.track.artwork && album === existing.track.album
    ? existing.track : { ...existing.track, spotifyId, artwork, ...(album ? { album } : {}),
      ...(linked ? { id: `yt:${youtubeId}`, youtubeId } : {}) };
  const nextLiked = liked ?? existing.liked;
  const disliked = liked === true ? false : existing.disliked;
  const aliasKeys = mergeAliasKeys(existing.aliasKeys ?? [], trackKeys(existing.track), trackKeys(page.track), trackKeys(track));
  const aliasesUnchanged = aliasKeys.length === existing.aliasKeys?.length
    && aliasKeys.every((key, at) => key === existing.aliasKeys?.[at]);
  if (track === existing.track && nextLiked === existing.liked && disliked === existing.disliked && aliasesUnchanged) return true;
  const library = local.library.map((entry) => entry === existing ? { ...entry, track, aliasKeys, liked: nextLiked, disliked } : entry);
  if (track === existing.track) await save({ library });
  else await player.updateLibraryTrack(library, existing.track, track);
  return true;
}

async function recordListened(track: Track, source: string, eventId?: string, aiVideoSource?: LibraryEntry["aiVideoSource"]): Promise<void> {
  // Commit the receipt with the play count so an interrupted session write can be retried.
  const persist = eventId ? (patch: Partial<LocalData>) => save({ ...patch, pendingNowPlayingEventId: eventId }) : save;
  const existing = findListenedEntry(track);
  const now = Date.now();
  if (existing) {
    const youtubeId = existing.track.youtubeId ?? track.youtubeId;
    const updated = {
      ...existing.track,
      id: youtubeId ? `yt:${youtubeId}` : existing.track.id,
      youtubeId,
      spotifyId: existing.track.spotifyId ?? track.spotifyId,
      ...(track.album && !existing.track.album ? { album: track.album } : {}),
      artwork: existing.track.artwork ?? track.artwork,
      durationSec: existing.track.durationSec ?? track.durationSec,
      tags: normalizeTags([...existing.track.tags, ...track.tags], Math.max(24, existing.track.tags.length)),
    };
    const videoSource = existing.aiVideoSource ?? aiVideoSource;
    const sameVideo = track.youtubeId && track.youtubeId === existing.track.youtubeId;
    const sourcePatch = existing.aiTitleFallback && sameVideo && videoSource
      && videoSource.durationSec === undefined && track.durationSec !== undefined
      ? { aiVideoSource: { ...videoSource, durationSec: track.durationSec } } : {};
    const library = local.library.map((entry) => entry === existing
      ? { ...entry, ...sourcePatch, track: updated,
        aliasKeys: mergeAliasKeys(entry.aliasKeys ?? [], trackKeys(entry.track), trackKeys(track), trackKeys(updated)),
        plays: entry.plays + 1, lastPlayedAt: now }
      : entry);
    await player.updateLibraryTrack(library, existing.track, updated, [], persist);
    void listeningLog.count(updated);
    return;
  }
  const added = newListenedEntry(track, source, now);
  await persist({
    library: [...local.library, {
      ...added, plays: 1, lastPlayedAt: now,
      metadataPermission: "auto",
      ...(aiVideoSource ? { aiTitleFallback: true, aiVideoSource: { ...aiVideoSource, durationSec: track.durationSec } } : {}),
    }],
  });
  void listeningLog.count(added.track);
  scheduleMetadataBatch();
}

async function finishNowPlayingEvent(eventId: string, recent: string[]): Promise<string[]> {
  if (!recent.includes(eventId)) {
    recent = [...recent, eventId].slice(-nowPlayingHistorySize);
    await chrome.storage.session.set({ nowPlayingEventIds: recent });
  }
  await persistLocalPatch({ pendingNowPlayingEventId: undefined });
  return recent;
}

async function acceptNowPlaying(track: Track, source: string, eventId: string): Promise<boolean> {
  if (!local.consent?.autoImport) return false;
  const { nowPlayingEventIds = [] } = await chrome.storage.session.get<{ nowPlayingEventIds?: string[] }>("nowPlayingEventIds");
  if (nowPlayingEventIds.includes(eventId)) return true;
  const unfinished = local.pendingNowPlayingEventId;
  const recent = unfinished ? await finishNowPlayingEvent(unfinished, nowPlayingEventIds) : nowPlayingEventIds;
  if (recent.includes(eventId)) return true;
  await recordListened(track, source, eventId);
  await finishNowPlayingEvent(eventId, recent);
  return true;
}

async function openDashboard(settingsHash = ""): Promise<void> {
  // 既に開いているダッシュボードがあれば、新しいタブを作らずにそのタブを前面に出す。
  // runtime.getContexts は自分の拡張機能のページだけを返すので "tabs" 権限は不要。
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["TAB" as chrome.runtime.ContextType] }).catch(() => []);
  const existing = contexts.find(context =>
    context.documentUrl?.split(/[?#]/, 1)[0] === dashboardUrl && context.tabId >= 0);
  if (existing) {
    try {
      await chrome.tabs.update(existing.tabId, { active: true, ...(settingsHash ? { url: dashboardUrl + settingsHash } : {}) });
      if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true });
      return;
    } catch { /* タブが閉じられた直後などは新しく開く */ }
  }
  await chrome.tabs.create({ url: dashboardUrl + settingsHash });
}

async function youtubeMessage(id: number, port: chrome.runtime.Port, message: YoutubeInbound): Promise<void> {
  if (youtubePorts.get(id) !== port || id !== player.tabId) return;
  await player.handleYoutube(id, message, port);
}

type OverlayAdd = Extract<OverlayInbound, { type: "add-current" | "add-page" | "add-page-url" }>;

/** Defense in depth: every Spotify entry point in the background refuses to run in a build without Spotify. */
function requireSpotifyEnabled(): void {
  if (!isSpotifyEnabled()) throw new AppError("errSpotifyDisabled");
}

async function addSpotifyPage(port: chrome.runtime.Port, tabId: number): Promise<boolean> {
  requireSpotifyEnabled();
  const generation = await run(async () => {
    if (tabId === player.tabId || !port.sender || nowPlayingSource(port.sender) !== "Spotify") {
      throw new AppError("errSpotifyOpenPage");
    }
    return dataGeneration;
  });
  // The port's sender is captured at connection time. Read the tab's latest URL after SPA navigation.
  const { url } = await chrome.tabs.get(tabId);
  if (!url || !parseSpotifyUrl(url)) throw new AppError("errSpotifySupportedPage");
  return Boolean(await saveAddedTracks(await resolveSpotifyUrl(url), generation));
}

async function addFromOverlay(port: chrome.runtime.Port, message: OverlayAdd): Promise<void> {
  const id = port.sender?.tab?.id;
  if (id === undefined || !overlays.has(port)) return;
  const response = { type: "overlay-result", ...(Number.isSafeInteger(message.requestId) ? { requestId: message.requestId } : {}) } as const;
  try {
    const alreadyAdded = message.type === "add-current" ? await addCurrent(id)
      : message.type === "add-page-url" ? await addSpotifyPage(port, id)
      : await run(() => addPageTrack({ kind: "overlay", sender: port.sender }, typeof message.liked === "boolean" ? message.liked : undefined, message.pageTarget));
    postOverlay(port, { ...response, ok: true, ...(alreadyAdded ? { alreadyAdded: true } : {}) });
  } catch (error) {
    postOverlay(port, { ...response, ...errorResult(error) });
  }
}

async function setOverlaySiteVisibility(host: string, hidden: boolean): Promise<boolean> {
  const sites = local.settings.overlayHiddenSites;
  if (sites.includes(host) === hidden) return false;
  if (hidden && sites.length >= MAX_OVERLAY_HIDDEN_SITES) {
    throw new AppError("errHiddenSitesLimit");
  }
  await save({ settings: { ...local.settings, overlayHiddenSites: hidden ? [...sites, host] : sites.filter(site => site !== host) } });
  return true;
}

async function setOverlayTabHidden(tabId: number, hidden: boolean): Promise<boolean> {
  await overlayTabs.ensure(tabId, local.overlayUiDefault);
  const changed = await overlayTabs.setHidden(tabId, hidden);
  await sendOverlayState([...overlays].filter(port => port.sender?.tab?.id === tabId));
  notifyPopupState(tabId);
  return changed;
}

async function changeOverlayVisibility(port: chrome.runtime.Port, message: OverlayVisibilityRequest): Promise<void> {
  const { scope } = message;
  if (scope !== "tab") return;
  const response = { type: "overlay-visibility-result", request: message.type, scope } as const;
  try {
    if (!overlays.has(port)) return;
    const tabId = port.sender?.tab?.id;
    if (tabId === undefined) throw new AppError("errTabUnavailable");
    const changed = await setOverlayTabHidden(tabId, message.type === "overlay-hide");
    postOverlay(port, { ...response, ok: true, changed });
  } catch (error) {
    postOverlay(port, { ...response, ...errorResult(error) });
  }
}

async function overlayMessage(port: chrome.runtime.Port, message: Exclude<OverlayInbound, OverlayAdd | OverlayVisibilityRequest>): Promise<void> {
  if (!overlays.has(port)) return;
  const id = port.sender?.tab?.id;
  switch (message.type) {
    case "page-artwork": {
      const page = pagePlaybackForOverlay(port.sender, id);
      const thumbnail = localPageArtwork(message.thumbnail);
      if (id !== undefined && page && page.pageTarget === message.pageTarget && thumbnail
        && pageThumbnails.get(id)?.thumbnail !== thumbnail) {
        pageThumbnails.set(id, { target: page.pageTarget, thumbnail });
        notifyPopupState();
        await sendOverlayState(overlays);
      }
      break;
    }
    case "page-media": {
      const page = pagePlaybackForOverlay(port.sender, id);
      if (id !== undefined && page && page.pageTarget === message.pageTarget) await updatePageMedia(id, page, message.media);
      break;
    }
    case "page-command":
      try {
        await commandPage({ kind: "overlay", sender: port.sender }, message);
        postOverlay(port, { type: "page-command-result", ok: true });
      } catch (error) { postOverlay(port, { type: "page-command-result", ...errorResult(error) }); }
      break;
    case "cmd":
      await player.command(message.cmd, message.value, playbackOrigin(port.sender?.tab));
      break;
    case "open-dashboard":
      await openDashboard(message.welcome === true ? "#welcome" : "");
      break;
    case "overlay-ui": {
      const ui = message.overlayUi;
      if (id !== undefined && ui && Number.isFinite(ui.x) && Number.isFinite(ui.y) && typeof ui.minimized === "boolean") {
        const overlayUiDefault = { x: ui.x, y: ui.y, minimized: ui.minimized };
        await overlayTabs.setUi(id, overlayUiDefault);
        await persistLocalPatch({ overlayUiDefault });
        if (Number.isSafeInteger(message.requestId)) postOverlay(port, { type: "overlay-ui-saved", requestId: message.requestId });
        await sendOverlayState([...overlays].filter(overlay => overlay.sender?.tab?.id === id));
      }
      break;
    }
  }
}

function verifySpotifyGeneration(generation: number): void {
  if (generation !== spotifyGeneration) throw new AppError("errSpotifySettingsChangedRetry");
}

async function refreshSpotifyAuth(clientId: string, generation: number, auth: SpotifyAuth): Promise<SpotifyAuth> {
  requireSpotifyEnabled();
  verifySpotifyGeneration(generation);
  if (local.spotifyAuth && local.spotifyAuth !== auth) return local.spotifyAuth;
  if (spotifyRefresh?.auth === auth) return spotifyRefresh.promise;
  const promise = refreshSpotify(clientId, auth.refreshToken).then((next) => run(async () => {
    verifySpotifyGeneration(generation);
    const updated = { ...next, clientId, displayName: auth.displayName };
    await save({ spotifyAuth: updated });
    return updated;
  }));
  spotifyRefresh = { auth, promise };
  try { return await promise; }
  finally { if (spotifyRefresh?.promise === promise) spotifyRefresh = undefined; }
}

async function spotifyCall<T>(call: (token: string) => Promise<T>): Promise<{ result: T; generation: number }> {
  requireSpotifyEnabled();
  const { clientId, generation, auth } = await run(async () => ({
    clientId: resolveSpotifyClientId(local.settings.spotifyClientId), generation: spotifyGeneration, auth: local.spotifyAuth,
  }));
  if (!auth || !clientId) throw new AppError("errSpotifyConnectRequired");
  const current = auth.expiresAt <= Date.now() + 30_000 ? await refreshSpotifyAuth(clientId, generation, auth) : auth;
  try { return { result: await call(current.accessToken), generation }; }
  catch (error) {
    if (!(error instanceof SpotifyApiError) || error.status !== 401) throw error;
    const updated = await refreshSpotifyAuth(clientId, generation, current);
    return { result: await call(updated.accessToken), generation };
  }
}

async function resolveSpotifyUrl(url: string): Promise<Track[]> {
  requireSpotifyEnabled();
  const { result, generation } = await spotifyCall(token => importSpotifyUrl(url, token));
  verifySpotifyGeneration(generation);
  return result;
}

async function spotifyConnect(): Promise<void> {
  requireSpotifyEnabled();
  if (spotifyConnecting) throw new AppError("errSpotifyConnecting");
  spotifyConnecting = true;
  let connectingGeneration: number | undefined;
  try {
    const { clientId, generation } = await run(async () => {
      spotifyError = undefined;
      await chrome.storage.session.remove(["spotifyError"]);
      notifyPopupState();
      connectingGeneration = spotifyGeneration;
      return { clientId: resolveSpotifyClientId(local.settings.spotifyClientId), generation: spotifyGeneration };
    });
    const auth = await connectSpotify(clientId);
    await run(async () => {
      if (clientId !== resolveSpotifyClientId(local.settings.spotifyClientId) || generation !== spotifyGeneration) {
        throw new AppError("errSpotifySettingsChangedReconnect");
      }
      await save({ spotifyAuth: { ...auth, clientId } });
      spotifyGeneration++;
    });
  } catch (error) {
    const localized = spotifyLoginLocalizedError(error);
    await run(async () => {
      if (connectingGeneration !== spotifyGeneration) return;
      spotifyError = localized.message;
      await chrome.storage.session.set({ spotifyError });
      notifyPopupState();
    });
    throw localized;
  } finally { spotifyConnecting = false; }
}

function assertAiRevision(revision: string | undefined): void {
  if (revision !== local.settings.ai.updatedAt) throw new AppError("errAiSettingsChangedConfirm");
}

function configuredAiTargets(settings: Settings): AiTarget[] {
  return aiTaskIds.flatMap(task => {
    const target = resolveAiTarget(settings, task);
    return target ? [target] : [];
  });
}

async function updateAiSettings(settings: Settings, request: Extract<DashboardRequest, { type: "settings-update" }>, updates: Partial<LocalData>): Promise<void> {
  assertAiRevision(request.aiRevision);
  const patch = request.settings;
  if (patch.ai !== undefined) settings.ai = parseAiConfig(patch.ai);
  if (patch.aiLocal !== undefined) settings.aiLocal = parseAiLocalSettings(patch.aiLocal);
  const previous = local.settings;
  const targets = configuredAiTargets(settings);
  const approved = configuredAiTargets(previous).filter(target => hasAiConsent({
    ...local, settings: { ai: target },
  }));
  const approvals = Array.isArray(request.aiApprovals) ? request.aiApprovals : [];
  const newlyApproved = (target: AiTarget) => !approved.some(old => !aiTargetRequiresApproval(old, target));
  const nextConfig = { ...settings.ai, updatedAt: previous.ai.updatedAt };
  const localChanged = JSON.stringify(settings.aiLocal) !== JSON.stringify(previous.aiLocal);
  const keyRemoval = !localChanged && nextConfig.providers.some(provider => !provider.apiKey
    && previous.ai.providers.some(old => old.id === provider.id && !!old.apiKey))
    && JSON.stringify({
      ...nextConfig, providers: nextConfig.providers.map(provider => ({
        ...provider, apiKey: provider.apiKey || previous.ai.providers.find(old => old.id === provider.id)?.apiKey || "",
      })),
    }) === JSON.stringify(previous.ai);
  if (!keyRemoval && targets.some(target => !local.consent || newlyApproved(target) && !approvals.includes(aiTarget(target)))) {
    throw new AppError("errAiConfirmDestination");
  }
  const origins = new Set(targets.filter(target => !keyRemoval && target.mode === "http" && newlyApproved(target)).map(target => target.baseUrl));
  for (const provider of settings.ai.providers) {
    const old = previous.ai.providers.find(item => item.id === provider.id);
    if (provider.enabled !== false && normalizeAiBaseUrl(provider.baseUrl)
      && (old?.baseUrl !== provider.baseUrl || old.enabled === false)) origins.add(provider.baseUrl);
  }
  for (const baseUrl of origins) await requireAiHost(baseUrl);
  const targetKeys = [...new Set(targets.filter(target => !keyRemoval || !newlyApproved(target)).map(aiTarget))];
  const consentChanged = !keyRemoval && targets.some(newlyApproved)
    || JSON.stringify(targetKeys) !== JSON.stringify(local.aiConsent?.targets ?? (local.aiConsent ? [local.aiConsent.target] : []));
  const changed = JSON.stringify(nextConfig) !== JSON.stringify(previous.ai) || localChanged;
  if (!changed && !consentChanged) {
    settings.ai = previous.ai;
    settings.aiLocal = previous.aiLocal;
    return;
  }
  settings.ai = { ...settings.ai, updatedAt: new Date(Math.max(Date.now(), (Date.parse(previous.ai.updatedAt) || 0) + 1)).toISOString() };
  if (consentChanged) updates.aiConsent = targetKeys.length ? { at: Date.now(), target: targetKeys[0], targets: targetKeys } : undefined;
}

async function updateSettings(patch: Partial<Settings>, request?: Extract<DashboardRequest, { type: "settings-update" }>): Promise<void> {
  const settings = { ...local.settings };
  Object.assign(settings, normalizeThemeSettings({ ...settings,
    ...(Object.hasOwn(patch, "theme") ? { theme: patch.theme } : {}),
    ...(Object.hasOwn(patch, "appearance") ? { appearance: patch.appearance } : {}),
    ...(Object.hasOwn(patch, "customThemes") ? { customThemes: patch.customThemes } : {}),
  }));
  if (typeof patch.displayName === "string") settings.displayName = [...patch.displayName.trim()].slice(0, MAX_FRIEND_NAME).join("");
  if (typeof patch.spotifyClientId === "string") settings.spotifyClientId = patch.spotifyClientId.trim();
  for (const key of ["shareByDefault", "overlayEnabled", "aiTaggingEnabled", "listeningLogEnabled", "showDeveloperInfo", "lyricsTranslationEnabled"] as const) {
    if (typeof patch[key] === "boolean") settings[key] = patch[key];
  }
  if (patch.playbackTarget === "panel" || patch.playbackTarget === "tab") settings.playbackTarget = patch.playbackTarget;
  const updates: Partial<LocalData> = { settings };
  if (request && (patch.ai !== undefined || patch.aiLocal !== undefined)) await updateAiSettings(settings, request, updates);
  const aiChanged = settings.ai !== local.settings.ai;
  const taggingChanged = settings.aiTaggingEnabled !== local.settings.aiTaggingEnabled;
  if (aiChanged) {
    aiQueue.cancel();
    aiSongs.stopActive();
    aiDiscovery.abort();
    aiDiscovery = new AbortController();
    updates.aiStatus = aiRoomStatus(approvedAiRooms({ ...local, ...updates, settings }), local.aiStatus);
    updates.aiStatus.running = false;
    updates.aiStatus.error = undefined;
    updates.aiStatus.errorCode = undefined;
  }
  if (resolveSpotifyClientId(settings.spotifyClientId) !== resolveSpotifyClientId(local.settings.spotifyClientId)) {
    spotifyGeneration++;
    spotifyError = undefined;
    await chrome.storage.session.remove(["spotifyError"]);
    updates.spotifyAuth = undefined;
  }
  if (taggingChanged && !settings.aiTaggingEnabled) aiQueue.stopTagging();
  // Withdrawing AI approval or removing the destination also erases translated lyrics.
  const withdrawn = lyricsAiWithdrawn(settings, updates);
  // Turning the switch off stops a running translation; its reply is neither shown nor cached.
  if (withdrawn || local.settings.lyricsTranslationEnabled && !settings.lyricsTranslationEnabled) lyricsTranslation.stop();
  await save(updates);
  if (withdrawn) await lyricsTranslationCache.clear();
  if (aiChanged) await syncOffscreen();
  if (aiChanged || taggingChanged) aiQueue.schedule();
}

async function updateConsent(request: ConsentUpdate): Promise<void> {
  if (!isGlobalMode(request.global) || typeof request.autoImport !== "boolean" || typeof request.allSites !== "boolean") {
    throw new AppError("errPrivacySelect");
  }
  const previous = local.consent;
  const newShare = request.global === "share" && previous?.global !== "share";
  if (newShare && request.shareLibrary !== "all" && request.shareLibrary !== "selected") {
    throw new AppError("errShareRangeSelect");
  }
  const updates: Partial<LocalData> = {
    consent: { version: CONSENT_VERSION, decidedAt: Date.now(), global: request.global,
      autoImport: request.autoImport, allSites: false },
    settings: { ...local.settings, autoImport: request.autoImport },
  };
  if (!previous) updates.aiConsent = undefined;
  if (newShare && request.shareLibrary === "all") {
    updates.library = local.library.map(entry => ({ ...entry, shared: !entry.disliked && !isAiSongTrack(entry.track) }));
  }
  if (request.global === "off") {
    nearby.clear();
    Object.assign(updates, { peers: {}, recommendations: [], onlinePeerIds: [], network: "offline", globalConnectingSince: undefined });
  } else if (request.global === "receive" && previous?.global === "share") {
    nearby.clear();
    updates.peers = Object.fromEntries(Object.entries(local.peers).map(([id, peer]) => [id,
      { ...peer, nearby: false, profile: profileFromList(peer.tracks) }]));
    updates.recommendations = recommendationsWithFriends(local.library, Object.values(updates.peers), local.friendState);
  }
  if (!previous || (previous.autoImport && !request.autoImport)) {
    const library = updates.library ?? local.library;
    const revoke = (entry: LocalLibraryEntry) => entry.metadataPermission === "auto"
      || (!previous && entry.metadataPermission === "explicit");
    if (library.some(revoke)) updates.library = library.map(entry =>
      revoke(entry) ? { ...entry, metadataPermission: undefined } : entry);
  }
  if (previous && ((previous.autoImport && !request.autoImport)
    || (previous.global !== "off" && request.global === "off") || (previous.global === "share" && request.global !== "share"))) {
    cancelMetadata();
    aiQueue.cancel();
    aiDiscovery.abort();
    aiDiscovery = new AbortController();
    if (local.aiStatus?.running) updates.aiStatus = { ...local.aiStatus, running: false };
  }
  if (request.global !== "off" && (!previous || previous.global === "off")) updates.globalConnectingSince = Date.now();
  await save(updates, false, "global-disabled");
  if (previous?.global !== request.global) {
    globalAiCatalog.replace([]);
    await player.preview.stop();
  }
  await syncOffscreen(previous?.global === "share" && request.global !== "share");
  if (!request.autoImport) {
    pagePlaybackByTab = {};
    pageThumbnails.clear();
    await chrome.storage.session.remove(["pagePlaybackByTab"]);
  }
}

async function clearData(): Promise<void> {
  await lyrics.clear();
  lyricsTranslation.stop();
  await lyricsTranslationCache.clear();
  spotifyGeneration++;
  spotifyError = undefined;
  dataGeneration++;
  // No play is logged while everything is erased; recording restarts afterwards.
  await listeningLog.suspend();
  try {
    await clearAllData();
  } finally {
    await listeningLog.resume();
  }
}

async function clearAllData(): Promise<void> {
  highScoreGeneration = undefined;
  aiQueue.cancel();
  aiSongs.stopActive();
  aiDiscovery.abort();
  aiDiscovery = new AbortController();
  cancelMetadata();
  pagePlaybackByTab = {};
  pageThumbnails.clear();
  clearTimeout(recommendationTimer);
  nearby.clear();
  await listen.reset();
  vault.reset();
  smartVault.reset();
  radioVault.reset();
  await globalAiCatalog.clear();
  const message: FriendOffscreenRequest = { target: "offscreen", type: "friend-clear", nodeId: local.nodeId ?? "" };
  let offscreenCleared = false;
  try {
    if (!await findOffscreen()) {
      await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: [chrome.offscreen.Reason.LOCAL_STORAGE],
        justification: "Clear local extension data stored in offscreen storage" });
    }
    const result: DashboardResult | undefined = await chrome.runtime.sendMessage(message);
    offscreenCleared = result?.ok === true;
  } catch {
    // Continue clearing browser-managed stores even if the DOM storage reset failed.
  } finally {
    if (await findOffscreen().catch(() => undefined)) {
      await chrome.offscreen.closeDocument().catch(() => { offscreenCleared = false; });
    }
  }
  offscreenContext = undefined;
  resetPublish();
  await player.reset();
  await sleepTimer.cancel();
  const otherStores = await Promise.allSettled([deleteExtensionDatabases()]);
  await chrome.storage.local.clear();
  networkDiagnostics.setEnabled(false);
  if (offscreenRecovery) await chrome.alarms.clear(offscreenRetryAlarm);
  await chrome.storage.session.clear();
  offscreenRecovery = undefined;
  local = await readLocal();
  await overlayTabs.load();
  queueOverlayState();
  await openDashboard("#welcome");
  if (!offscreenCleared || otherStores.some(result => result.status === "rejected")) {
    throw new AppError("errClearDataPartial");
  }
}

async function globalAiDashboard(message: Extract<GlobalAiDashboardRequest, { peer: string }>): Promise<DashboardResult> {
  const plan = await run(async () => {
    if (!recommendationsEnabled() || typeof message.peer !== "string" || typeof message.gid !== "string") {
      throw new AppError("errPreviewTrackNotFound");
    }
    const offer = globalAiCatalog.find(message.peer, message.gid);
    if (!offer) throw new AppError("errPreviewTrackNotFound");
    if (message.type === "global-ai-hide") {
      await globalAiCatalog.hide(offer);
      return;
    }
    const token = await player.prepareGlobalPreview(offer);
    const { volume, muted } = local.settings;
    const request = { target: "offscreen", type: "global-ai-audio", cmd: "load", token,
      peer: offer.peer, gid: offer.gid, volume, muted } satisfies GlobalAiPreviewRequest;
    return { token, result: chrome.runtime.sendMessage<GlobalAiPreviewRequest, DashboardResult>(request).catch(() => undefined) };
  });
  if (!plan || (await plan.result)?.ok === true) return { ok: true };
  await run(() => player.preview.finish(plan.token));
  return { ok: false, errorCode: "errPreviewAudioFailed", error: t("errPreviewAudioFailed") };
}

type NetworkDashboardRequest = Extract<DashboardRequest, { type: "spotify-connect" | "spotify-import" | "enrich" | "library-add" }>;

async function dashboardNetworkMessage(message: NetworkDashboardRequest): Promise<void | LibraryAddResult | EnrichResult> {
  switch (message.type) {
    case "library-add": {
      if (message.url === undefined) {
        await run(async () => {
          const track = sanitizeTrack(message.track);
          if (!track) throw new AppError("errAddTrackInvalid");
          await saveManualEntries(addEntries([track], { liked: message.liked === true, fromCard: true }));
        });
        break;
      }
      const input = classifyLibraryUrl(message.url);
      if (input.kind === "error") return { ok: false, libraryAddError: input.error };
      const generation = await run(async () => dataGeneration);
      let tracks: Track[];
      let aiVideoSource: LibraryEntry["aiVideoSource"];
      try {
        if (input.kind === "spotify") {
          tracks = await resolveSpotifyUrl(input.url);
        } else {
          const video = await fetchYouTubeTrack(input.id);
          const track = sanitizeTrack(video);
          if (!track) return { ok: false, libraryAddError: "youtubeLookup" };
          tracks = [track];
          aiVideoSource = video.aiVideoSource;
        }
      } catch {
        return { ok: false, libraryAddError: input.kind === "youtube" ? "youtubeLookup" : "spotifyLookup" };
      }
      try {
        const trackId = await saveAddedTracks(tracks, generation, {
          liked: message.liked === true, aiVideoSource, submissionId: message.submissionId,
          listenerTags: normalizeTags(message.tags ?? []), userYouTubeId: input.kind === "youtube" ? input.id : undefined,
        });
        return trackId ? { ok: false, libraryAddError: "duplicate", trackId } : { ok: true };
      } catch {
        return { ok: false, libraryAddError: "save" };
      }
    }
    case "spotify-connect":
      requireSpotifyEnabled();
      await run(async () => { if (!local.consent) throw new AppError("errSetupRequired"); });
      await spotifyConnect();
      break;
    case "spotify-import": {
      requireSpotifyEnabled();
      await run(async () => { if (!local.consent) throw new AppError("errSetupRequired"); });
      const { result, generation } = await spotifyCall(importTopTracks);
      await run(async () => {
        verifySpotifyGeneration(generation);
        await saveManualEntries(addEntries(result, { liked: true }));
      });
      break;
    }
    case "enrich": {
      const { entry, generation, signal } = await run(async () => {
        const current = local.library.find(item => item.track.id === message.trackId);
        if (!current || (!local.consent && current.metadataPermission !== "manual")) {
          throw new AppError("errEnrichSetupRequired");
        }
        const entry: LocalLibraryEntry = current.metadataPermission === "manual" ? current : { ...current, metadataPermission: "explicit" };
        if (entry !== current) await save({ library: local.library.map(item => item === current ? entry : item) });
        return { entry, generation: dataGeneration, signal: metadataRequests.signal };
      });
      await enrichEntry(entry, generation, signal, true);
      if (signal.aborted) throw new AppError("errEnrichAbortedByPrivacy");
      // Enrichment may merge entries and change the track ID; the dashboard needs the current one.
      const current = await run(async () => generation === dataGeneration ? findCurrentEntry(entry) : undefined);
      // Credits are fetched only on this manual path, never by the automatic batch. The reply does not wait for
      // them: the dashboard asks with cachedOnly, which shares this lookup while it runs.
      if (current && creditsAllowed(current) && !signal.aborted) void loadCredits(current, generation, signal).catch(() => undefined);
      aiQueue.schedule();
      return current && current.track.id !== entry.track.id ? { ok: true, trackId: current.track.id } : { ok: true };
    }
  }
}

async function sendFriendCommand(command: FriendOffscreenCommand): Promise<FriendReply> {
  if (!local.consent) throw localizedError("vaultErrorSetup");
  const context = await findOffscreen();
  if (!context || context.contextId !== offscreenContext?.contextId) await syncOffscreen();
  const request: FriendOffscreenRequest = { target: "offscreen", type: "friend-command", nodeId: local.nodeId!, command };
  const response: FriendReply | undefined = await chrome.runtime.sendMessage(request);
  return response ?? { ok: false, errorCode: "friendsPreparing", error: t("friendsPreparing") };
}

async function sendListenCommand(command: ListenCommand): Promise<FriendReply> {
  if (!local.consent) throw localizedError("vaultErrorSetup");
  const context = await findOffscreen();
  if (!context || context.contextId !== offscreenContext?.contextId) await syncOffscreen();
  const request: ListenOffscreenRequest = { target: "offscreen", type: "listen-command", nodeId: local.nodeId!, command };
  const response: FriendReply | undefined = await chrome.runtime.sendMessage(request);
  return response ?? { ok: false, errorCode: "listenPreparing", error: t("listenPreparing") };
}

function friendDisplayName(): string {
  return [...local.settings.displayName.trim()].slice(0, MAX_FRIEND_NAME).join("");
}

async function dashboardMessage(message: Exclude<DashboardRequest, NetworkDashboardRequest>, origin?: PlaybackOrigin): Promise<void | FriendReply | AiSettingsUpdateResult> {
  switch (message.type) {
    case "library-update": {
      const { patch, trackId } = message;
      const library = local.library.map((entry) => {
        if (entry.track.id !== trackId) return entry;
        const disliked = patch.liked === true ? false : patch.disliked ?? entry.disliked;
        const updated = {
          ...entry,
          liked: disliked ? false : patch.liked ?? entry.liked,
          disliked,
          shared: !isAiSongTrack(entry.track) && (patch.shared ?? entry.shared),
          ...(typeof patch.friendHidden === "boolean" ? { friendHidden: patch.friendHidden } : {}),
        };
        if (patch.tags) {
          const tags = normalizeTags(patch.tags);
          const listenerTags = new Set([...(entry.listenerTags ?? []), ...normalizeTags(patch.addedTags ?? [])]);
          updated.track = { ...entry.track, tags };
          updated.listenerTags = tags.filter(tag => listenerTags.has(tag));
        }
        return updated;
      });
      await save({ library });
      break;
    }
    case "library-remove":
      await save({ library: local.library.filter((entry) => entry.track.id !== message.trackId) });
      break;
    case "play":
      await player.play(message.source, message.index, message.trackId, message.shuffle, origin);
      break;
    case "listen-create":
      return sendListenCommand({ type: "create" });
    case "listen-join":
      return sendListenCommand({ type: "join", inputId: message.inputId });
    case "listen-leave":
      return sendListenCommand({ type: "leave" });
    case "listen-end":
      return sendListenCommand({ type: "end" });
    case "listen-guest-control":
      return sendListenCommand({ type: "guest-control", allowed: message.allowed === true });
    case "listen-invite":
      return sendListenCommand({ type: "invite", did: message.did });
    case "listen-accept":
      return sendListenCommand({ type: "accept", did: message.did });
    case "listen-dismiss":
      return sendListenCommand({ type: "dismiss", did: message.did });
    case "friend-create-invite":
      return sendFriendCommand({ type: "create", name: friendDisplayName() });
    case "friend-preview-invite":
      return sendFriendCommand({ type: "preview", inputId: message.inputId });
    case "friend-request":
      return sendFriendCommand({ type: "request", inputId: message.inputId, name: friendDisplayName() });
    case "friend-revoke-invite":
      return sendFriendCommand({ type: "revoke", id: message.id });
    case "friend-approve":
      return sendFriendCommand({ type: "approve", id: message.id });
    case "friend-reject":
      return sendFriendCommand({ type: "reject", id: message.id });
    case "friend-remove":
      return sendFriendCommand({ type: "remove", did: message.did });
    case "friend-play": {
      const state = local.friendState;
      const track = state.friends.some(friend => friend.did === message.did)
        ? state.libraries[message.did]?.tracks.find(item => item.track.id === message.trackId)?.track
        : undefined;
      if (!track) throw localizedError("friendsTrackMissing");
      await player.playFriendTrack(track, origin);
      break;
    }
    case "radio-start":
      await player.startRadio(message.seed, origin);
      break;
    case "radio-stop":
      await player.stopRadio();
      break;
    case "settings-update":
      await updateSettings(message.settings, message);
      if (message.settings.ai !== undefined || message.settings.aiLocal !== undefined) {
        return { ok: true, aiRevision: local.settings.ai.updatedAt, aiConsent: local.aiConsent };
      }
      break;
    case "consent-update":
      await updateConsent(message);
      break;
    case "overlay-hide":
    case "overlay-unhide": {
      const host = normalizeOverlaySite(message.host);
      if (message.scope !== "site" || !host) throw new AppError("errOverlaySiteInvalid");
      await setOverlaySiteVisibility(host, message.type === "overlay-hide");
      break;
    }
    case "ai-tag-now":
      if (!hasAiConsent(local, "tagging") && !hasAiConsent(local, "name")) throw new AppError("errAiTaggingConfirmSettings");
      if (!local.settings.aiTaggingEnabled) throw new AppError("errAiTaggingEnableSetting");
      // Tagging runs when the info check finishes, so newly added songs are counted as targets.
      manualTaggingRequested = true;
      scheduleMetadataBatch(true);
      break;
    case "ai-probe-mistl":
    case "ai-models":
      break;
    case "spotify-disconnect":
      spotifyGeneration++;
      spotifyError = undefined;
      await chrome.storage.session.remove(["spotifyError"]);
      await save({ spotifyAuth: undefined });
      break;
    case "clear-data":
      await clearData();
      break;
    case "listening-log-clear":
      await listeningLog.clear();
      break;
  }
}

async function dashboardAiModels(request: Extract<DashboardRequest, { type: "ai-probe-mistl" | "ai-models" }>): Promise<AiModelsResult> {
  const signal = await run(async () => {
    if (!local.consent || request.consent !== true) throw new AppError("errAiCheckEndpoint");
    assertAiRevision(request.aiRevision);
    return aiDiscovery.signal;
  });
  const probe = request.type === "ai-probe-mistl";
  const baseUrl = probe ? MISTL_BASE_URL : normalizeAiBaseUrl(request.baseUrl);
  if (!baseUrl) throw new AppError("errAiCheckBaseUrl");
  const { apiKey } = parseAiSettings({ mode: "none", apiKey: probe ? undefined : request.apiKey });
  await requireAiHost(baseUrl);
  assertAiRevision(request.aiRevision);
  signal.throwIfAborted();
  const models = await listAiModels({ baseUrl, apiKey }, fetch, signal);
  signal.throwIfAborted();
  assertAiRevision(request.aiRevision);
  return { ok: true, models };
}

function acceptPageState(message: NowPlayingState, sender: chrome.runtime.MessageSender): Promise<boolean> {
  return run(async () => {
    if (!local.consent?.autoImport) return false;
    const source = nowPlayingPage(sender);
    const tabId = sender.tab?.id;
    if (!source || tabId === undefined || tabId === player.tabId
      || sender.documentLifecycle && sender.documentLifecycle !== "active") return false;
    // Ignore late messages from a document that has been replaced.
    if (sender.documentId && [...overlays].some(port => port.sender?.tab?.id === tabId
      && port.sender.documentId && port.sender.documentId !== sender.documentId)) return false;
    const { site, origin } = source;
    // Chrome keeps sender.url at the document's initial URL across YouTube
    // pushState. The top-level tab URL on this message reflects the current video.
    const senderUrl = sender.tab?.url ?? overlayUrls.get(tabId) ?? sender.url;
    const youtubePage = site === "YouTube" || site === "YouTube Music";
    if (youtubePage && senderUrl && overlaySiteFromUrl(senderUrl) === new URL(origin).hostname
      && [...overlays].some(port => port.sender?.tab?.id === tabId && port.sender.documentId === sender.documentId)) {
      overlayUrls.set(tabId, senderUrl);
    }
    if ("cleared" in message) {
      if (message.cleared !== true) return false;
      const page = pagePlaybackByTab[tabId];
      if (page?.origin === origin && page.documentId === sender.documentId) await setPagePlayback(tabId);
      return true;
    }
    // Chrome supplies the tab URL; keep only the current watch-page key in
    // session state so an SPA snapshot cannot be shown on another video.
    const youtubePageKey = youtubePage ? pagePlaybackVideoKey(senderUrl) : undefined;
    const track = toListenedTrack({
      title: message.title, artist: message.artist, artwork: message.artwork, album: message.album,
      spotifyId: site === "Spotify" ? message.spotifyId : undefined,
      youtubeId: youtubePageKey?.slice("yt:".length),
    });
    const album = typeof message.album === "string" ? message.album.trim().slice(0, 200) || undefined : undefined;
    if (!track || typeof message.playing !== "boolean") {
      // A rejected YouTube snapshot must not keep the previous song on the same document.
      const page = pagePlaybackByTab[tabId];
      if (youtubePage && page?.origin === origin && page.documentId === sender.documentId) await setPagePlayback(tabId);
      return false;
    }
    const previous = pagePlaybackByTab[tabId];
    const same = previous?.origin === origin && previous.documentId === sender.documentId
      && previous.youtubePageKey === youtubePageKey && previous.track.id === track.id
      && previous.track.title === track.title && previous.track.artist === track.artist && previous.album === album;
    const playing = same && previous.media?.available ? previous.media.playing : message.playing;
    const activeAt = same ? playing !== previous.playing ? pageActivityTime() : previous.activeAt
      : playing ? pageActivityTime() : undefined;
    await setPagePlayback(tabId, { site, origin, documentId: sender.documentId, youtubePageKey, track, album, playing,
      pageTarget: same ? previous.pageTarget : crypto.randomUUID(), activeAt, media: same ? previous.media : undefined });
    return true;
  });
}

async function popupMessage(message: PopupRequest, origin?: PlaybackOrigin, fromPopup = false): Promise<PopupStateResult | void> {
  switch (message.type) {
    case "popup-state": {
      const { overlayEnabled, overlayHiddenSites, playbackTarget, autoImport, shareByDefault, aiTaggingEnabled } = local.settings;
      const state = await playerView();
      const selection = fromPopup ? selectedPage(popupPageReceiver(message.tabId), remotePageAllowed(state)) : undefined;
      return {
        ok: true,
        state,
        globalConnectingSince: local.globalConnectingSince,
        playlists: Object.values(local.playlists.items).sort((a, b) => b.updatedAt - a.updatedAt)
          .map(({ id, name, tracks }) => ({ id, name, trackCount: tracks.length })),
        ...(selection ? { page: pageView(selection, true) } : {}),
        spotify: { connected: Boolean(local.spotifyAuth), displayName: local.spotifyAuth?.displayName,
          clientId: local.settings.spotifyClientId, error: spotifyError },
        tabHidden: isTabId(message.tabId) && overlayTabs.get(message.tabId).hidden,
        settings: { overlayEnabled, overlayHiddenSites, playbackTarget, autoImport, shareByDefault, aiTaggingEnabled,
          consent: local.consent, aiConfigured: hasAiConsent(local, "tagging") || hasAiConsent(local, "name") },
      };
    }
    case "popup-page-command":
      if (fromPopup) return commandPage(popupPageReceiver(message.tabId), message);
      break;
    case "popup-add-page":
      if (!fromPopup || typeof message.pageTarget !== "string" || !message.pageTarget
        || message.liked !== undefined && typeof message.liked !== "boolean") break;
      await addPageTrack(popupPageReceiver(message.tabId), message.liked, message.pageTarget);
      return;
    case "popup-overlay": {
      if (!isTabId(message.tabId) || typeof message.visible !== "boolean") break;
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const host = overlaySiteFromUrl(tab?.url);
      if (!host) throw new AppError("errPopupOverlaySiteUnavailable");
      if (message.scope === "tab") await setOverlayTabHidden(message.tabId, !message.visible);
      else if (message.scope === "site") {
        if (host !== message.host) throw new AppError("errPopupSiteChangedReopen");
        await setOverlaySiteVisibility(host, !message.visible);
      }
      else break;
      return;
    }
    case "settings-update": {
      if (!message.settings || typeof message.settings !== "object") break;
      const { overlayEnabled, playbackTarget, shareByDefault, aiTaggingEnabled, spotifyClientId } = message.settings;
      return updateSettings({ overlayEnabled, playbackTarget, shareByDefault, aiTaggingEnabled, spotifyClientId });
    }
    case "consent-update":
      return updateConsent(message);
    case "player-command":
      if (["toggle", "next", "prev", "like", "volume", "mute", "repeat", "shuffle", "seek"].includes(message.cmd)) {
        const source = !origin && fromPopup && ["toggle", "next", "prev", "seek"].includes(message.cmd)
          ? playbackOrigin((await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []))[0]) : origin;
        return player.command(message.cmd, message.value, source);
      }
      break;
    case "play":
      if (message.source === "mix" || (typeof message.source === "string" && message.source.startsWith("playlist:")
        && message.source.length > "playlist:".length && Object.hasOwn(local.playlists.items, message.source.slice("playlist:".length)))) {
        return player.play(message.source, undefined, undefined, undefined, origin);
      }
      break;
    case "open-dashboard":
      if (message.welcome === true) return openDashboard("#welcome");
      if (message.settings === "privacy") return openDashboard("#settings/privacy");
      return openDashboard(message.settings === true ? "#settings-overlay" : "");
  }
  throw new AppError("errPopupActionInvalid");
}

function isPlaylistMutation(request: { type: string }): request is PlaylistRequest {
  return [
    "playlist-create", "playlist-update", "playlist-delete", "playlist-restore", "playlist-add",
    "playlist-remove", "playlist-reorder", "playlist-save-mix", "playlist-duplicate",
  ].includes(request.type);
}

const pageChanged = () => new AppError("errSourceTabChanged");

function popupPageReceiver(tabId?: number): PageReceiver {
  if (tabId !== undefined && !isTabId(tabId)) throw pageChanged();
  return { kind: "popup", tabId };
}

async function resolveSelectedPage(receiver: PageReceiver, pageTarget: string) {
  if (typeof pageTarget !== "string" || !pageTarget
    || receiver.kind === "overlay" && !overlaySenderSite(receiver.sender)) throw pageChanged();
  const selection = selectedPage(receiver, remotePageAllowed(await playerView()));
  if (!selection || selection.page.pageTarget !== pageTarget) throw pageChanged();
  if (receiver.kind === "overlay" && selection.remote && ![...overlays].some(port => port.sender?.tab?.id === receiver.sender?.tab?.id
    && port.sender?.documentId === receiver.sender?.documentId)) throw pageChanged();
  return selection;
}

async function relayPage(tabId: number, page: PagePlayback, cmd: PageMediaCommand["cmd"], value?: number) {
  if (!page.documentId || tabId === player.tabId) throw pageChanged();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const url = tab?.pendingUrl ?? tab?.url;
  if (tab?.pendingUrl !== undefined || !url || !URL.canParse(url) || new URL(url).origin !== page.origin
    || page.youtubePageKey !== undefined && pagePlaybackVideoKey(url) !== page.youtubePageKey) throw pageChanged();
  // Route to the original top-level document, not whatever now occupies the tab.
  const request: PageMediaCommand = { type: "page-media-command", pageTarget: page.pageTarget, cmd, value };
  // A frozen/unresponsive tab (or a stalled play() promise) must not hold
  // the background's serialized state queue indefinitely.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let response: PageMediaReply | undefined;
  try {
    response = await Promise.race([
      chrome.tabs.sendMessage(tabId, request, { frameId: 0, documentId: page.documentId }).catch(() => undefined),
      new Promise<undefined>(resolve => { timeout = setTimeout(resolve, 3000); }),
    ]);
  } finally { clearTimeout(timeout); }
  if (response?.ok !== true || !validPageMedia(response.media)) throw pageChanged();
  return { tab, media: response.media };
}

async function requireSelectedPage(receiver: PageReceiver, pageTarget: string) {
  const selection = await resolveSelectedPage(receiver, pageTarget);
  if (receiver.kind === "popup" || selection.remote) await relayPage(selection.tabId, selection.page, "validate");
  return selection;
}

async function commandPage(receiver: PageReceiver, message: Pick<Extract<OverlayInbound, { type: "page-command" }>, "pageTarget" | "cmd" | "value">) {
  const { tabId, page, remote } = await resolveSelectedPage(receiver, message.pageTarget);
  if (receiver.kind === "overlay" && !remote || !["play", "pause", "seek", "focus"].includes(message.cmd)
    || message.cmd === "seek" && (!Number.isFinite(message.value) || message.value! < 0)) throw pageChanged();
  const { tab, media } = await relayPage(tabId, page, message.cmd === "focus" ? "validate" : message.cmd, message.value);
  if (message.cmd === "focus") {
    await chrome.tabs.update(tabId, { active: true });
    if (isTabId(tab?.windowId)) await chrome.windows.update(tab.windowId, { focused: true });
  } else await updatePageMedia(tabId, page, media);
}

async function preparePlaylistPageTrack(sender: chrome.runtime.MessageSender, trackId: string, pageTarget?: string, tabId?: number) {
  const unavailable = () => new AppError("errPageTrackChanged");
  const id = sender.tab?.id;
  const host = overlaySenderSite(sender);
  const fromPopup = sender.url?.split(/[?#]/, 1)[0] === popupUrl;
  if (typeof trackId !== "string" || trackId.length > 200 || fromPopup && pageTarget === undefined
    || !fromPopup && (!host || id === undefined)) throw unavailable();
  if (pageTarget !== undefined) {
    // The picker keeps the original snapshot identity from list to mutation.
    // Never fall back to importing the receiver's URL for a stale remote song.
    const getTrack = async () => {
      const receiver = fromPopup ? popupPageReceiver(tabId) : { kind: "overlay" as const, sender };
      const { page } = await requireSelectedPage(receiver, pageTarget);
      if (page.track.id !== trackId) throw unavailable();
      return playlistTrackSnapshot(page.track);
    };
    return getTrack;
  }
  if (!host || id === undefined) throw unavailable();
  const pageTrack = () => pagePlaybackForOverlay(sender, id)?.track;
  const requireUrl = async () => {
    if (id === player.tabId) throw unavailable();
    const url = (await chrome.tabs.get(id)).url;
    if (!url || overlaySiteFromUrl(url) !== host || playlistPageTrackId(url) !== trackId) throw unavailable();
    return url;
  };
  const plan = await run(async () => {
    const track = pageTrack();
    if (track?.id === trackId) return { track, generation: dataGeneration };
    const url = await requireUrl();
    const stored = local.library.find(entry => trackKeys(entry.track).includes(trackId))?.track;
    return { track: stored, url, generation: dataGeneration };
  });
  let track = plan.track;
  if (!track && plan.url) {
    track = trackId.startsWith("sp:") ? (await resolveSpotifyUrl(plan.url)).find(item => item.spotifyId === trackId.slice(3))
      : sanitizeTrack(await fetchYouTubeTrack(trackId.slice(3)));
  }
  if (!track) throw new AppError("errPageTrackInfoFailed");
  return async () => {
    if (plan.generation !== dataGeneration) throw unavailable();
    if (plan.url) await requireUrl();
    else if (pageTrack()?.id !== trackId) throw unavailable();
    return playlistTrackSnapshot(track);
  };
}

async function playlistPickerMessage(
  request: PlaylistPickerRequest, sender: chrome.runtime.MessageSender,
): Promise<PlaylistListResult | PlaylistMutationResult> {
  switch (request.type) {
    case "playlist-list": {
      const getTrack = request.page === true ? await preparePlaylistPageTrack(sender, request.trackId, request.pageTarget, request.tabId)
        : () => request.track !== undefined ? validatePlaylistTrack(request.track) : undefined;
      return run(async () => {
        const track = await getTrack();
        const identity = playlistTrackIdentity(local.library);
        const keys = track && identity(track);
        return {
          ok: true,
          playlists: Object.values(local.playlists.items).map(({ id, name, tracks }) => ({
            id, name, containsTrack: keys !== undefined && tracks.some(item => [...identity(item)].some(key => keys.has(key))),
          })),
        };
      });
    }
    case "playlist-add-page":
    case "playlist-create-page": {
      const getTrack = await preparePlaylistPageTrack(sender, request.trackId, request.pageTarget, request.tabId);
      return playlists.handle(async () => {
        const tracks = [await getTrack()];
        return request.type === "playlist-add-page" ? { type: "playlist-add", id: request.id, tracks }
          : { type: "playlist-create", name: request.name, tracks };
      });
    }
    default:
      return playlists.handle(request);
  }
}

async function shortcut(command: string, tab?: chrome.tabs.Tab): Promise<void> {
  switch (command) {
    case "playback-toggle": return player.command("toggle", undefined, playbackOrigin(tab));
    case "playback-next": return player.command("next", undefined, playbackOrigin(tab));
    case "playback-prev": return player.command("prev", undefined, playbackOrigin(tab));
    case "volume-up": return player.adjustVolume(1);
    case "volume-down": return player.adjustVolume(-1);
    case "toggle-overlay": {
      const active = tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      const id = active?.id;
      if (!active || !isTabId(id)) return;
      const hasSite = active.url !== undefined ? Boolean(overlaySiteFromUrl(active.url))
        : [...overlays].some(port => port.sender?.tab?.id === id && overlaySenderSite(port.sender));
      if (hasSite) await setOverlayTabHidden(id, !overlayTabs.get(id).hidden);
    }
  }
}

async function diagnosticRequest(message: NetworkDiagnosticsRequest): Promise<NetworkDiagnosticsResult> {
  const result = (entries: NetworkDiagnosticEntry[] = []): NetworkDiagnosticsResult => ({
    enabled: networkDiagnostics.enabled, network: local.network, entries,
  });
  if (message.action === "configure" && typeof message.enabled === "boolean") {
    const wasEnabled = networkDiagnostics.enabled;
    await configureNetworkDiagnostics(message.enabled);
    await offscreenDiagnosticsSetting;
    if (networkDiagnostics.enabled && !wasEnabled) {
      networkDiagnostics.record("status", "info", () => ({ event: "state", status: local.network, reason: "recording-enabled" }));
    }
  }
  if (!networkDiagnostics.enabled) return result();
  const clear = message.action === "clear";
  if (clear) networkDiagnostics.clear();
  const generation = networkDiagnostics.generation;
  const request: NetworkDiagnosticsRequest = { target: "offscreen", type: "network-diagnostics", action: clear ? "clear" : "snapshot" };
  const offscreen: { entries?: NetworkDiagnosticEntry[] } | undefined = await chrome.runtime.sendMessage(request).catch(() => undefined);
  const offscreenEntries = Array.isArray(offscreen?.entries) ? offscreen.entries : undefined;
  if (clear && !offscreenEntries && await findOffscreen()) throw new AppError("errOffscreenLogClearFailed");
  if (clear || !networkDiagnostics.enabled || networkDiagnostics.generation !== generation) return result();
  return result([...networkDiagnostics.snapshot(), ...(offscreenEntries ?? [])].sort((left, right) => left.time - right.time));
}

chrome.runtime.onMessage.addListener((message: LyricsRequest | LyricsTranslationRequest | OffscreenEvent | LocalAudioEvent | GlobalAiPreviewEvent | GlobalAiDashboardRequest | DashboardRequest | PopupRequest | NowPlayingListened | NowPlayingState | VaultDataRequest | ({ target: "background" } & SmartVaultRequest) | ({ target: "background" } & RadioVaultRequest) | AiSongContextRequest | AiSongInternalRequest | AiSongDashboardRequest | ({ target: "background" } & PlaybackRequest) | ({ target: "background" } & PlaylistPickerRequest) | NetworkDiagnosticsRequest | { target: "background"; type: "peer-version-counts" }, sender, reply: (result: LyricsResult | LyricsTranslationState | LyricsTranslationResult | { needsList: boolean } | { enabled: boolean } | DashboardResult | LibraryAddResult | PopupStateResult | NowPlayingResult | AiModelsResult | PlaylistListResult | PlaylistMutationResult | VaultDataResult | SmartVaultResult | RadioVaultResult | RadioStationResult | AiSongReply | AiSongContextReply | NetworkDiagnosticsResult | TrackCreditsResult | EnrichResult | { version: number; count: number }[]) => void) => {
  if (message?.type === "np-state") {
    void acceptPageState(message, sender).then(
      (accepted) => reply({ accepted }), () => reply({ accepted: false }),
    );
    return true;
  }
  if (message?.type === "np-listened") {
    void run(async () => {
      if (!local.consent?.autoImport || sender.tab?.id === player.tabId) return false;
      const source = nowPlayingSource(sender);
      const track = source && toListenedTrack({ title: message.title, artist: message.artist, artwork: message.artwork, album: message.album,
        spotifyId: source === "Spotify" ? message.spotifyId : undefined });
      const album = typeof message.album === "string" ? message.album.trim() : undefined;
      if (source === "YouTube" && track && !isYouTubeMusicMetadata(track.artist, album)) return false;
      const { eventId } = message;
      return !!(source && track && typeof eventId === "string" && nowPlayingEventPattern.test(eventId))
        && acceptNowPlaying(track, source, eventId);
    }).then(
      (accepted) => reply({ accepted }), () => reply({ accepted: false }),
    );
    return true;
  }
  if (sender.id !== chrome.runtime.id || message?.target !== "background") return;
  if (message.type === "ai-song-context") {
    if (sender.url !== offscreenUrl || sender.tab) return;
    void aiSongContext(message).then(reply, () => reply({ ok: false }));
    return true;
  }
  if (message.type === "vault-snapshot" || message.type === "vault-apply") {
    if (sender.url !== offscreenUrl || sender.tab) return;
    void run(async () => {
      if (!local.consent) throw localizedError("vaultErrorSetup");
      return vault.handle(message);
    }).then(reply, () => reply({ ok: false, errorCode: "errVaultProcessFailed", error: t("errVaultProcessFailed") }));
    return true;
  }
  if (message.type === "smart-vault-snapshot" || message.type === "smart-vault-apply") {
    if (sender.url !== offscreenUrl || sender.tab) return;
    void run(async () => {
      if (!local.consent) throw localizedError("vaultErrorSetup");
      return smartVault.handle(message);
    }).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "radio-vault-snapshot" || message.type === "radio-vault-apply") {
    if (sender.url !== offscreenUrl || sender.tab) return;
    void run(async () => {
      if (!local.consent) throw localizedError("vaultErrorSetup");
      return radioVault.handle(message);
    }).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (sender.url === offscreenUrl) {
    if (sender.tab) return;
    if (isAiSongInternalRequest(message)) {
      void aiSongs.internal(message).then(reply, error => reply(errorResult(error)));
      return true;
    }
    if (message.type === "local-audio-event") {
      enqueue(() => player.handleLocal(message as unknown as LocalAudioEvent));
      return;
    }
    if (message.type === "global-ai-audio-event") {
      enqueue(async () => {
        if (sender.documentId && sender.documentId !== offscreenContext?.documentId) return;
        const ended = message.event === "state" && message.ended === true && message.token === player.preview.current?.token;
        await player.preview.handle(message);
        if (ended) await sleepTimer.ended();
      });
      return;
    }
    if (message.type === "peer-hello") {
      void run(async () => {
        await handleOffscreen(message, sender.documentId);
        const peer = local.peers[message.id];
        return { needsList: !!peer && message.count > 0 && peer.tracks.length === 0 };
      }).then(reply, () => reply({ needsList: false }));
      return true;
    }
    enqueue(() => handleOffscreen(message as OffscreenEvent, sender.documentId));
    return;
  }
  const page = sender.url?.split(/[?#]/, 1)[0];
  if (message.type === "global-rejoin") {
    if (page !== dashboardUrl && page !== popupUrl) return;
    void run(async () => {
      if (globalConnectionState(local.consent, local.network, local.globalConnectingSince, Date.now()) !== "failed-or-stalled") return;
      if (!await findOffscreen() || (offscreenRecovery && !offscreenRecovery.ready)) {
        await syncOffscreen(false, true);
        return;
      }
      const request: GlobalRejoinRequest = { target: "offscreen", type: "global-rejoin", manual: true };
      try {
        const result = await chrome.runtime.sendMessage(request);
        if (!result?.ok) await networkStatus("error", "global-join-failed");
      } catch (error) {
        await networkStatus("error", "global-join-failed", error);
      }
    }).then(() => reply({ ok: true }), error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "peer-version-counts") {
    if (page !== dashboardUrl) return;
    void run(async () => local.settings.showDeveloperInfo && local.consent?.global !== "off" ? peerVersions.counts() : [])
      .then(reply, () => reply([]));
    return true;
  }
  if (message.type === "network-diagnostics") {
    if (page !== dashboardUrl || !["snapshot", "clear", "configure"].includes(message.action)) return;
    void run(() => diagnosticRequest(message)).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "lyrics-translation-state" || message.type === "lyrics-translation-start" || message.type === "lyrics-translation-cancel") {
    if (page !== dashboardUrl && page !== panelUrl) return;
    void lyricsTranslation.handle(message).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "lyrics-state" || message.type === "lyrics-consent" || message.type === "lyrics-get") {
    if (page !== dashboardUrl && page !== panelUrl) return;
    const operation = message.type === "lyrics-state" ? lyrics.state()
      : message.type === "lyrics-consent" ? lyrics.consent(message)
      : run(() => playerView()).then(view => lyrics.get(view));
    void operation.then(reply, () => reply({ status: "disabled" }));
    return true;
  }
  if (["queue-add", "queue-remove", "queue-move", "queue-clear", "queue-state", "queue-select"].includes(message.type)) {
    if (page !== dashboardUrl && page !== panelUrl) return;
    const request = message as import("../shared/messages").QueueRequest;
    const operation = request.type === "queue-select" && page === dashboardUrl
      ? runPlayback({}, sender, origin => player.queue(request, origin))
      : run(() => player.queue(request));
    void operation.then(
      result => reply(result), error => reply(errorResult(error)),
    );
    return true;
  }
  if (message.type === "radio-stop") {
    // Ending a radio keeps the queue and playback, so every player surface may ask for it.
    if (page !== dashboardUrl && page !== popupUrl && page !== panelUrl) return;
    void run(() => player.stopRadio()).then(() => reply({ ok: true }), error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "sleep-timer") {
    if (page !== dashboardUrl && page !== popupUrl && page !== panelUrl) return;
    void run(() => sleepTimer.set(message.value)).then(() => reply({ ok: true }), error => reply(errorResult(error)));
    return true;
  }
  if (page === panelUrl && message.type === "settings-update") {
    void run(async () => {
      const settings = message.settings;
      if (!settings || typeof settings !== "object" || Array.isArray(settings) || Object.keys(settings).length !== 1
        || !Object.prototype.hasOwnProperty.call(settings, "playbackTarget")
        || (settings.playbackTarget !== "tab" && settings.playbackTarget !== "panel")) {
        throw new AppError("errPlaybackTargetInvalid");
      }
      await updateSettings({ playbackTarget: settings.playbackTarget });
    }).then(() => reply({ ok: true }), error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "global-ai-preview" || message.type === "global-ai-hide") {
    if (page !== dashboardUrl) return;
    void globalAiDashboard(message).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (page === dashboardUrl && isAiSongDashboardRequest(message)) {
    void aiSongs.dashboard(message).then(reply, error =>
      reply(error instanceof AiConsentRequiredError ? aiRpcFailure(error, t("errActionFailed")) : errorResult(error)));
    return true;
  }
  if (page === panelUrl && message.type === "open-dashboard" && message.welcome === true) {
    void run(() => openDashboard("#welcome")).then(() => reply({ ok: true }), error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "start-playback" || message.type === "open-player-tab") {
    if (page !== dashboardUrl && page !== popupUrl && page !== panelUrl && !overlaySenderSite(sender)) return;
    const operation = message.type === "start-playback"
      ? runPlayback(message, sender, origin => player.start(origin))
      : run(() => player.openTab());
    void operation.then(() => reply({ ok: true }), error => reply(errorResult(error)));
    return true;
  }
  if (isPlaylistMutation(message) && page === dashboardUrl) {
    void playlists.handle(message).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (isSmartPlaylistRequest(message) && page === dashboardUrl) {
    void smartPlaylists.handle(message).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (isRadioStationRequest(message)) {
    if (page !== dashboardUrl) return;
    // A saved station starts through the ordinary radio start, with the same checks (listen-together, candidates).
    const operation: Promise<RadioStationResult> = message.type === "radio-station-start"
      ? runPlayback(message, sender, async origin => {
        await player.startRadio(radioStations.seed(message.id), origin);
        return { ok: true as const, id: message.id };
      })
      : radioStations.handle(message);
    void operation.then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (message.type === "playlist-list" || message.type === "playlist-add" || message.type === "playlist-create"
    || message.type === "playlist-add-page" || message.type === "playlist-create-page") {
    const overlay = overlaySenderSite(sender) !== undefined;
    if (!overlay && page !== dashboardUrl && page !== popupUrl && page !== panelUrl) return;
    void playlistPickerMessage(message, sender).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (page === dashboardUrl && (message.type === "popup-state" || message.type === "player-command")) {
    const operation = message.type === "player-command" && message.cmd === "select"
      ? runPlayback({}, sender, origin => player.command("select", message.value, origin))
      : run(() => popupMessage(message as PopupRequest, playbackOrigin(sender.tab)));
    void operation.then(
      result => reply(result ?? { ok: true }), error => reply(errorResult(error)),
    );
    return true;
  }
  if (page === popupUrl) {
    const request = message as PopupRequest;
    if (request.type === "spotify-connect" || request.type === "spotify-import") {
      void dashboardNetworkMessage({ target: "background", type: request.type }).then(
        () => reply({ ok: true }), error => reply(errorResult(error)),
      );
      return true;
    }
    if (request.type === "spotify-disconnect") {
      void run(() => dashboardMessage({ target: "background", type: "spotify-disconnect" })).then(
        () => reply({ ok: true }), error => reply(errorResult(error)),
      );
      return true;
    }
    const operation = request.type === "play"
      ? runPlayback(request, sender, origin => popupMessage(request, origin, true))
      : run(() => popupMessage(request, undefined, true));
    void operation.then(result => reply(result ?? { ok: true }), error => reply(errorResult(error)));
    return true;
  }
  if (page !== dashboardUrl) return;
  if (message.type === "beat-lock-high-score" || message.type === "beat-lock-save-high-score") {
    void run(async () => {
      const generation = await getHighScoreGeneration(message.type === "beat-lock-high-score");
      if (message.type === "beat-lock-high-score") {
        if (generation === undefined) throw new AppError("errHighScoreLoadFailed");
        return { ok: true as const, score: validBeatLockScore(local.beatLockHighScore), generation };
      }
      // Erasure invalidates requests already queued by the old dashboard session.
      if (generation === undefined || message.generation !== generation) return { ok: true as const };
      const score = Math.max(validBeatLockScore(local.beatLockHighScore), validBeatLockScore(message.score));
      if (score > validBeatLockScore(local.beatLockHighScore)) await save({ beatLockHighScore: score });
      return { ok: true as const };
    }).then(reply, error => reply(errorResult(error)));
    return true;
  }
  const request = message as DashboardRequest;
  if (request.type === "playback-retry-link") {
    void run(() => player.retryWithYouTubeLink(request.trackId, request.url, playbackOrigin(sender.tab)))
      .then(reply, () => reply({ ok: false, errorCode: "playbackLinkFailed", error: t("playbackLinkFailed") }));
    return true;
  }
  if (request.type === "track-credits") {
    void trackCredits(request.trackId, request.cachedOnly === true).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (request.type === "ai-probe-mistl" || request.type === "ai-models") {
    void dashboardAiModels(request).then(reply, error => reply(aiRpcFailure(error, t("errAiSongModelsFailed"))));
    return true;
  }
  if (request.type === "text-playlist-generate" || request.type === "text-playlist-cancel" || request.type === "text-playlist-save") {
    void textPlaylists.handle(request).then(reply, error => reply(errorResult(error)));
    return true;
  }
  if (request.type === "mix-create" || request.type === "mix-remake" || request.type === "mix-rename" || request.type === "mix-delete") {
    void mixes.handle(request).then(() => reply({ ok: true }), error => reply(errorResult(error)));
    return true;
  }
  const operation = request.type === "play" || request.type === "friend-play" || request.type === "radio-start"
    ? runPlayback(request, sender, origin => dashboardMessage(request, origin))
    : request.type === "spotify-connect" || request.type === "spotify-import" ||
    request.type === "enrich" || request.type === "library-add"
    ? dashboardNetworkMessage(request) : run(() => dashboardMessage(request));
  void operation.then(result => reply(result ?? { ok: true }), (error) => reply(errorResult(error)));
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (visualizer.connect(port)) { enqueue(async () => { visualizer.sync(); }); return; }
  if (port.sender?.id !== chrome.runtime.id) return;
  // A running text-to-playlist request stops when its dashboard tab closes or reloads.
  if (port.sender.url?.split(/[?#]/, 1)[0] === dashboardUrl && textPlaylists.watchPort(port)) return;
  // A running lyrics translation stops when its dashboard or side panel closes or reloads.
  if ([dashboardUrl, panelUrl].includes(port.sender.url?.split(/[?#]/, 1)[0] ?? "") && lyricsTranslation.watchPort(port)) return;
  if (port.name === "global-ai-catalog" && port.sender.url?.split(/[?#]/, 1)[0] === dashboardUrl) {
    globalAiCatalog.connect(port);
    enqueue(async () => {});
    return;
  }
  if (port.name === "vault-data" && port.sender.url === offscreenUrl && !port.sender.tab) {
    vaultPorts.add(port);
    port.onDisconnect.addListener(() => vaultPorts.delete(port));
    return;
  }
  if (port.name === "popup" && [popupUrl, dashboardUrl].includes(port.sender.url?.split(/[?#]/, 1)[0] ?? "")) {
    connectPopup(port);
    return;
  }
  // Chrome's side panel connection has a document URL but no sender tab or frame ID.
  if (port.name === "player-panel" && port.sender.url === panelUrl && !port.sender.tab) {
    connectPanel(port);
    return;
  }
  if (port.sender.frameId !== 0) return;
  const id = port.sender.tab?.id;
  if (id === undefined) return;
  if (port.name === "overlay") {
    if (port.sender.documentLifecycle && port.sender.documentLifecycle !== "active") return;
    for (const previous of overlays) {
      if (previous.sender?.tab?.id === id && previous.sender.documentId && port.sender.documentId
        && previous.sender.documentId !== port.sender.documentId) overlays.delete(previous);
    }
    if (port.sender.tab?.url ?? port.sender.url) overlayUrls.set(id, (port.sender.tab?.url ?? port.sender.url)!);
    overlays.add(port);
    port.onDisconnect.addListener(() => {
      overlays.delete(port);
      if (![...overlays].some(overlay => overlay.sender?.tab?.id === id)) overlayUrls.delete(id);
      enqueue(async () => {
        if (pagePlaybackByTab[id]) {
          notifyPopupState();
          await sendOverlayState(overlays);
        }
      });
    });
    port.onMessage.addListener((message: OverlayInbound) => {
      if (message.type === "add-current" || message.type === "add-page" || message.type === "add-page-url") void addFromOverlay(port, message);
      else if (message.type === "overlay-hide" || message.type === "overlay-unhide") enqueue(() => changeOverlayVisibility(port, message));
      else enqueue(() => overlayMessage(port, message));
    });
    enqueue(async () => {
      if (!overlays.has(port)) return;
      const page = pagePlaybackByTab[id];
      if (page && page.documentId !== port.sender?.documentId) await setPagePlayback(id);
      else if (page) notifyPopupState();
      await prunePeers();
      await sendOverlayState(overlays);
      await syncOffscreen();
    });
  } else if (port.name === "yt" && port.sender.url?.startsWith("https://www.youtube.com/")) {
    youtubePorts.set(id, port);
    port.onDisconnect.addListener(() => { if (youtubePorts.get(id) === port) youtubePorts.delete(id); });
    enqueue(async () => {
      if (youtubePorts.get(id) !== port) return;
      if (id === player.tabId) port.postMessage({ type: "yt-observe", active: true });
      await player.connectYoutube(port);
    });
    port.onMessage.addListener((message: YoutubeInbound) => {
      enqueue(() => youtubeMessage(id, port, message));
    });
  }
});
// プリレンダリング等でタブが置き換わっても、タブごとのミニプレーヤーの状態を引き継ぐ (tabs 権限は不要)
chrome.tabs.onReplaced?.addListener((addedTabId, removedTabId) => {
  player.noteTabReplacement(removedTabId, addedTabId);
  overlayUrls.delete(removedTabId);
  for (const port of overlays) if (port.sender?.tab?.id === removedTabId) overlays.delete(port);
  enqueue(async () => {
    await player.tabReplaced(removedTabId, addedTabId);
    if (player.tabId === addedTabId) youtubePorts.get(addedTabId)?.postMessage({ type: "yt-observe", active: true });
    await overlayTabs.replace(removedTabId, addedTabId);
    await setPagePlayback(removedTabId);
  });
});
chrome.tabs.onActivated.addListener((info) => {
  player.noteTabActivation(info);
  enqueue(() => player.tabActivated(info));
});
chrome.tabs.onRemoved.addListener((id) => {
  overlayUrls.delete(id);
  youtubePorts.delete(id);
  for (const port of overlays) if (port.sender?.tab?.id === id) overlays.delete(port);
  enqueue(async () => {
    await overlayTabs.remove(id);
    await player.tabRemoved(id);
    await setPagePlayback(id);
  });
});
// "tabs" 権限は付けない (閲覧履歴の警告が出るため)。youtube.com のホスト権限だけで、
// YouTube 内の URL は見え、YouTube 外へ出ると tab.url が undefined になる。それを「離脱」とみなす。
chrome.tabs.onUpdated.addListener((id, { url, status }, tab) => {
  if (url === undefined && status !== "loading") return;
  const visible = url ?? tab?.pendingUrl ?? tab?.url ?? "about:blank";
  if ([...overlays].some(port => port.sender?.tab?.id === id)) overlayUrls.set(id, visible);
  enqueue(async () => {
    await player.tabUpdated(id, visible);
    const page = pagePlaybackByTab[id];
    // YouTube SPA "loading" can arrive after the new np-state. A real reload
    // has another documentId, and a different watch URL is filtered above.
    const loadingDocument = status === "loading" && (page?.youtubePageKey === undefined || !page.documentId);
    if (page && (loadingDocument || !URL.canParse(visible) || new URL(visible).origin !== page.origin
      || page.youtubePageKey !== undefined && pagePlaybackVideoKey(visible) !== page.youtubePageKey)) {
      await setPagePlayback(id);
    } else {
      await sendOverlayState([...overlays].filter(port => port.sender?.tab?.id === id));
    }
  });
});
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === offscreenRetryAlarm) enqueue(async () => {
    if (offscreenRecovery) await syncOffscreen();
  });
  if (name === SLEEP_ALARM) enqueue(() => sleepTimer.alarm(name));
  if (name === peerExpiryAlarm) {
    enqueue(prunePeers);
    enqueue(expireTombstones);
  }
  if (name === metadataAlarm) {
    peerVersions.prune();
    scheduleMetadataBatch(true);
    void lyrics.prune().catch(() => {});
    void lyricsTranslationCache.prune().catch(() => {});
  }
});
chrome.commands.onCommand.addListener((command, tab) => enqueue(() => shortcut(command, tab)));
chrome.runtime.onStartup.addListener(() => enqueue(() => syncOffscreen()));
chrome.idle?.onStateChanged.addListener(state => {
  if (state !== "active") return;
  enqueue(async () => {
    if (!recommendationsEnabled()) return;
    if (!await findOffscreen()) {
      await syncOffscreen();
      return;
    }
    const request: GlobalRejoinRequest = { target: "offscreen", type: "global-rejoin" };
    await chrome.runtime.sendMessage(request);
  });
});
chrome.runtime.onInstalled.addListener(({ reason }) => enqueue(async () => {
  if (reason === "install" || (reason === "update" && !local.consent)) await openDashboard("#welcome");
}));
enqueue(async () => {});

