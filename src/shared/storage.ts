import { isLegacyDefaultDisplayName, LocalizedError, localizedError, localizedLanguage, localizedMessage as t } from "./localized-message";
import type { LibraryEntry, PeerState, Recommendation, Track } from "../core/types";
import type { RadioSeed } from "../core/radio";
import { FEATURE_DIM, PROTOCOL_VERSION } from "../core/constants";
import { recommend } from "../core/recommender";
import { limitStoredPeers } from "../core/peer-cache";
import { recommendationsWithFriends } from "./friend-recommendations";
import type { FriendStatus, NetworkStatus, PlaySource } from "./messages";
import { emptyLlmConfig } from "@tik-choco/mistai/llm-config";
import type { SharedLlmConfigV1 } from "@tik-choco/mistai/llm-config";
import type { LlmLocalSettings } from "@tik-choco/mistai/preact";
import { emptyAiLocalSettings, migrateAiSettings, parseAiLocalSettings } from "./ai-config";
import type { AiStatus, AiTagCache } from "./ai-config";
import { emptyFriendState } from "./friends";
import type { FriendState } from "./friends";
import { migrateMixStore, mixStoreViews } from "./mixes";
import type { Mix, MixStore, MixTrackSnapshots } from "./mixes";
import { emptyPlaylists } from "./playlists";
import type { PlaylistStore } from "./playlists";
import { emptySmartPlaylists } from "./smart-playlists";
import type { SmartPlaylistStore } from "./smart-playlists";
import { parseSmartPlaylists } from "./smart-playlist-validation";
import { emptyRadioStations } from "./radio-stations";
import type { RadioStationStore } from "./radio-stations";
import { parseRadioStations } from "./radio-station-validation";
import { DEFAULT_VOLUME, isVolume } from "./volume";
import { currentConsent } from "./consent";
import type { Consent } from "./consent";
import type { AiConsent } from "./ai-consent";
import { resolveSpotifyClientId } from "./spotify-config";
import { readAiSongs } from "./ai-songs";
import type { AiSongBackup, AiSongs } from "./ai-songs";
import { defaultThemeSettings, normalizeThemeSettings } from "./theme-settings";
import type { ThemeSettings } from "./theme-settings";
import { validBeatLockScore } from "./beat-lock-score";
import { isListeningLogKey } from "../core/listening-log";

export interface Settings extends ThemeSettings {
  displayName: string;
  shareByDefault: boolean;
  overlayEnabled: boolean;
  overlayHiddenSites: string[];
  playbackTarget: "panel" | "tab";
  volume: number;
  muted: boolean;
  repeat?: "off" | "all" | "one";
  shuffled?: boolean;
  autoImport: boolean;
  aiTaggingEnabled: boolean;
  /** Keep the on-device listening log (default true). Turning it off keeps the stored log. */
  listeningLogEnabled: boolean;
  /** 近くのピアの数など、開発者向けの情報をミニプレーヤーとダッシュボードに出す (既定 false)。 */
  showDeveloperInfo: boolean;
  /** Offer AI translation and reading of the shown lyrics (default false). Each send is still confirmed. */
  lyricsTranslationEnabled: boolean;
  spotifyClientId: string;
  ai: SharedLlmConfigV1;
  aiLocal: LlmLocalSettings;
}

export interface PlayerState {
  queue: Track[];
  queueIndex: number;
  /** "friend" and "radio" cannot be rebuilt from a PlaySource. */
  source: PlaySource | "friend" | "radio";
  playlistShuffled?: true;
  playlistRetained?: true;
  queueOrder?: number[];
}

/** Ephemeral radio state. Valid only while `player.source === "radio"`; never part of backups. */
export interface RadioState {
  seed: RadioSeed;
  startedAt: number;
  /** Identity keys of each track this radio played, oldest first (max 500 tracks). */
  history: string[][];
}

export interface OverlayUi {
  x: number;
  y: number;
  minimized: boolean;
}

export interface SpotifyAuth {
  clientId?: string;
  displayName?: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export type LocalLibraryEntry = LibraryEntry & { metadataPermission?: "manual" | "auto" | "explicit" };

export interface HomeVisit {
  lastSeenAt: number;
  seenRecommendationIds: string[];
  friendTrackIds: string[];
}

export interface LocalData {
  homeVisit?: HomeVisit;
  beatLockHighScore?: number;
  library: LocalLibraryEntry[];
  libraryDeleted?: Record<string, number>;
  libraryPrunedBefore?: number;
  settingsUpdatedAt?: number;
  pendingNowPlayingEventId?: string;
  peers: Record<string, PeerState>;
  /** Version of every cached GLOBAL profile, also marking completion of the unversioned-peer migration. */
  peersProtocol?: number;
  recommendations: Recommendation[];
  settings: Settings;
  player: PlayerState;
  radio?: RadioState;
  overlayUiDefault?: OverlayUi;
  /** Legacy shared position, removed after migration. */
  overlayUi?: OverlayUi;
  nodeId?: string;
  did?: string;
  migrations?: { anonShareV1?: boolean; anonShareV2?: boolean };
  consent?: Consent;
  aiConsent?: AiConsent;
  spotifyAuth?: SpotifyAuth;
  onlinePeerIds: string[];
  network: NetworkStatus;
  globalConnectingSince?: number;
  publishRevision?: { digest: string; rev: number; trackIds?: string[] };
  friendPublishRevision?: { digest: string; rev: number };
  friendState: FriendState;
  mixes: Mix[];
  mixStore?: MixStore;
  mixTracks: MixTrackSnapshots;
  playlists: PlaylistStore;
  smartPlaylistsV1?: SmartPlaylistStore;
  /** Saved radio stations: names and starting points only. */
  radioStationsV1?: RadioStationStore;
  /** Read failures are transient. The original storage values remain protected from writes. */
  playlistReadErrors?: Partial<Record<PlaylistStorageKey, string>>;
  friendStatus?: FriendStatus;
  aiStatus?: AiStatus;
  aiRequestTimes?: number[];
  aiTagCache?: AiTagCache;
  aiSongs?: AiSongs;
  aiSongBackup?: AiSongBackup;
}

type PlaylistStorageKey = "playlists" | "smartPlaylistsV1" | "radioStationsV1";
const readErrorKeys = { playlists: "vaultErrorPlaylistRead", smartPlaylistsV1: "vaultErrorSmartPlaylistRead", radioStationsV1: "vaultErrorRadioRead" } as const;

export class PlaylistReadError extends LocalizedError {
  constructor(key: PlaylistStorageKey, detail: string, overrideMessage = false) {
    super(readErrorKeys[key]);
    this.name = "PlaylistReadError";
    this.message = overrideMessage ? detail : playlistReadErrorText(key, detail);
  }
}

export function assertPlaylistStoreReadable(data: LocalData, key: PlaylistStorageKey): void {
  const error = data.playlistReadErrors?.[key];
  if (error) throw new PlaylistReadError(key, error, true);
}

function readPlaylistStore(value: unknown): PlaylistStore {
  const dictionary = (item: unknown): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item);
  const timestamp = (item: unknown): item is number => typeof item === "number" && Number.isFinite(item) && item >= 0;
  if (!dictionary(value) || !dictionary(value.items) || !dictionary(value.deleted)
    || value.prunedBefore !== undefined && !timestamp(value.prunedBefore)) throw localizedError("vaultErrorPlaylistFormat");
  for (const [id, raw] of Object.entries(value.items)) {
    if (!dictionary(raw) || raw.id !== id || typeof raw.name !== "string" || !Array.isArray(raw.tracks)
      || !timestamp(raw.createdAt) || !timestamp(raw.updatedAt) || raw.updatedAt < raw.createdAt
      || raw.description !== undefined && typeof raw.description !== "string"
      || raw.visibility !== undefined && raw.visibility !== "private") throw localizedError("vaultErrorPlaylistFormat");
    for (const track of raw.tracks) {
      if (!dictionary(track) || typeof track.id !== "string" || !track.id || typeof track.title !== "string"
        || typeof track.artist !== "string" || !Array.isArray(track.tags) || track.tags.some(tag => typeof tag !== "string")
        || ["youtubeId", "spotifyId", "localAudioId", "artwork"].some(key => track[key] !== undefined && typeof track[key] !== "string")
        || track.durationSec !== undefined && (typeof track.durationSec !== "number" || !Number.isFinite(track.durationSec))) {
        throw localizedError("vaultErrorPlaylistTrack");
      }
    }
  }
  if (Object.values(value.deleted).some(time => !timestamp(time))) throw localizedError("vaultErrorPlaylistDeletedAt");
  return { ...value, prunedBefore: value.prunedBefore ?? 0 } as unknown as PlaylistStore;
}

function playlistReadErrorText(key: PlaylistStorageKey, reason: string): string {
  const message = t(readErrorKeys[key]);
  return localizedLanguage() === "ja" ? message + reason : `${message} ${reason}`;
}

function playlistReadError(key: PlaylistStorageKey, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return playlistReadErrorText(key, reason);
}

export const defaultSettings: Settings = {
  ...defaultThemeSettings,
  displayName: "",
  shareByDefault: false,
  overlayEnabled: true,
  overlayHiddenSites: [],
  playbackTarget: "tab",
  volume: DEFAULT_VOLUME,
  muted: false,
  repeat: "off",
  shuffled: false,
  autoImport: false,
  aiTaggingEnabled: true,
  listeningLogEnabled: true,
  showDeveloperInfo: false,
  lyricsTranslationEnabled: false,
  spotifyClientId: "",
  ai: emptyLlmConfig(),
  aiLocal: emptyAiLocalSettings(),
};

export const defaultPlayer: PlayerState = { queue: [], queueIndex: -1, source: "mix" };

export const anonymousPeerName = (_id?: string): string => "";

export function displayNameOrDefault(name?: string): string {
  return name?.trim() || t("defaultListenerName");
}

export function anonymousShareMigration(data: LocalData): Partial<LocalData> | undefined {
  if (data.migrations?.anonShareV2) return;
  return {
    library: data.library.map(entry => entry.shared ? { ...entry, shared: false } : entry),
    settings: { ...data.settings, shareByDefault: false },
    migrations: { ...data.migrations, anonShareV2: true },
  };
}

export const MAX_OVERLAY_HIDDEN_SITES = 200;

const hostnamePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;

export function overlaySiteFromUrl(value: string | undefined): string | undefined {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return;
  const host = url.hostname.replace(/\.+$/, "");
  if (host.startsWith("[") || (host.length <= 253 && hostnamePattern.test(host))) return host;
}

export function normalizeOverlaySite(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || /[\s/?#@]/.test(value)) return;
  const url = `https://${value}/`;
  return URL.canParse(url) ? overlaySiteFromUrl(url) : undefined;
}

function readOverlayHiddenSites(value: unknown): string[] {
  const sites = new Set<string>();
  if (Array.isArray(value)) {
    for (const item of value) {
      const host = normalizeOverlaySite(item);
      if (host) sites.add(host);
      if (sites.size >= MAX_OVERLAY_HIDDEN_SITES) break;
    }
  }
  return [...sites];
}

export async function readLocal({ migrateOverlayUi = false, migratePlaybackTarget = false, migratePeers = false, migrateAi = false } = {}): Promise<LocalData> {
  const { overlayUi, lyricsCache: _lyricsCache, lyricsTranslationCache: _lyricsTranslationCache,
    lyricsTranslationView: _lyricsTranslationView, ...everything } = await chrome.storage.local
    .get<Partial<LocalData> & { lyricsCache?: unknown; lyricsTranslationCache?: unknown; lyricsTranslationView?: unknown }>();
  // The listening log lives in its own keys and never enters LocalData, so nothing derived from LocalData can carry it.
  const stored = Object.fromEntries(Object.entries(everything).filter(([key]) => !isListeningLogKey(key))) as Partial<LocalData>;
  const consent = currentConsent(stored.consent);
  const globalEnabled = consent !== undefined && consent.global !== "off";
  const overlayUiDefault = stored.overlayUiDefault ?? overlayUi;
  const mixStore = stored.mixStore ?? migrateMixStore(stored.mixes, stored.mixTracks);
  const playlistReadErrors: LocalData["playlistReadErrors"] = {};
  let playlists = emptyPlaylists();
  try { if (stored.playlists !== undefined) playlists = readPlaylistStore(stored.playlists); }
  catch (error) { playlistReadErrors.playlists = playlistReadError("playlists", error); }
  let smartPlaylistsV1 = emptySmartPlaylists();
  try { if (stored.smartPlaylistsV1 !== undefined) smartPlaylistsV1 = parseSmartPlaylists(stored.smartPlaylistsV1); }
  catch (error) { playlistReadErrors.smartPlaylistsV1 = playlistReadError("smartPlaylistsV1", error); }
  let radioStationsV1 = emptyRadioStations();
  try { if (stored.radioStationsV1 !== undefined) radioStationsV1 = parseRadioStations(stored.radioStationsV1); }
  catch (error) { playlistReadErrors.radioStationsV1 = playlistReadError("radioStationsV1", error); }
  if (migrateOverlayUi && overlayUi !== undefined) {
    if (stored.overlayUiDefault === undefined) await chrome.storage.local.set({ overlayUiDefault });
    await chrome.storage.local.remove(["overlayUi"]);
  }
  const peersCompatible = stored.peersProtocol === PROTOCOL_VERSION;
  // 現行版の印が付いていても、次元の違うベクトルは dot が短いほうに合わせて誤った類似度を出すため読み込まない。
  const cachedPeers = peersCompatible
    ? Object.fromEntries(Object.entries(stored.peers ?? {}).filter(([, peer]) => peer.profile?.vector?.length === FEATURE_DIM))
    : {};
  const retainedPeers = limitStoredPeers(cachedPeers);
  const peers = Object.fromEntries(Object.entries(retainedPeers).map(([id, peer]) => [id, { ...peer, name: anonymousPeerName(id) }]));
  const hasLegacyNames = Object.entries(retainedPeers).some(([id, peer]) => peer.name !== peers[id].name);
  const peersTrimmed = retainedPeers !== cachedPeers;
  const onlinePeerIds = peersTrimmed
    ? (stored.onlinePeerIds ?? []).filter(id => Object.hasOwn(peers, id)) : stored.onlinePeerIds ?? [];
  const recommendations = peersTrimmed
    ? recommendationsWithFriends(stored.library ?? [], Object.values(peers), stored.friendState ?? emptyFriendState())
    : hasLegacyNames ? recommend(stored.library ?? [], Object.values(peers)) : stored.recommendations ?? [];
  if (migratePeers && !peersCompatible) {
    await chrome.storage.local.set({ peers: {}, peersProtocol: PROTOCOL_VERSION, recommendations: [], onlinePeerIds: [] });
  } else if (migratePeers && peersTrimmed) {
    await chrome.storage.local.set({ peers, peersProtocol: PROTOCOL_VERSION, recommendations, onlinePeerIds });
  }
  const legacySettings = (stored.settings ?? {}) as Partial<Settings> & { inPagePlayback?: unknown; openPlayerInForeground?: unknown };
  const { inPagePlayback: _inPagePlayback, openPlayerInForeground: _openPlayerInForeground, ...savedSettings } = legacySettings;
  let ai = emptyLlmConfig();
  let aiLocal = emptyAiLocalSettings();
  try { ai = migrateAiSettings(stored.settings?.ai); } catch { /* Invalid connection data stays disabled. */ }
  try { aiLocal = parseAiLocalSettings(savedSettings.aiLocal); } catch { /* Invalid task data follows the default model. */ }
  const settings: Settings = {
    ...defaultSettings, ...savedSettings,
    ...normalizeThemeSettings(savedSettings),
    displayName: typeof savedSettings.displayName === "string" && !isLegacyDefaultDisplayName(savedSettings.displayName)
      ? savedSettings.displayName : "",
    overlayHiddenSites: readOverlayHiddenSites(savedSettings.overlayHiddenSites),
    playbackTarget: savedSettings.playbackTarget === "panel" ? "panel" : "tab",
    volume: isVolume(savedSettings.volume) ? savedSettings.volume : DEFAULT_VOLUME,
    muted: savedSettings.muted === true,
    repeat: savedSettings.repeat === "all" || savedSettings.repeat === "one" ? savedSettings.repeat : "off",
    shuffled: savedSettings.shuffled === true,
    autoImport: consent?.autoImport ?? false,
    aiTaggingEnabled: savedSettings.aiTaggingEnabled !== false,
    listeningLogEnabled: savedSettings.listeningLogEnabled !== false,
    lyricsTranslationEnabled: savedSettings.lyricsTranslationEnabled === true,
    ai,
    aiLocal,
  };
  const storedAi = stored.settings?.ai;
  const needsAiMigration = migrateAi && (!storedAi || typeof storedAi !== "object" || !("v" in storedAi));
  const needsPlaybackMigration = migratePlaybackTarget && (Object.hasOwn(legacySettings, "inPagePlayback") || Object.hasOwn(legacySettings, "openPlayerInForeground"));
  if (needsAiMigration || needsPlaybackMigration) {
    // The background initializer writes the canonical connection and task settings together.
    await chrome.storage.local.set({ settings });
  }
  const authClientId = stored.spotifyAuth?.clientId ?? settings.spotifyClientId.trim();
  const spotifyAuth = stored.spotifyAuth && authClientId && authClientId === resolveSpotifyClientId(settings.spotifyClientId)
    ? { ...stored.spotifyAuth, clientId: authClientId } : undefined;
  return {
    library: [],
    player: defaultPlayer,
    ...stored,
    beatLockHighScore: validBeatLockScore(stored.beatLockHighScore),
    spotifyAuth,
    overlayUiDefault,
    consent,
    peers: globalEnabled ? peers : {},
    peersProtocol: PROTOCOL_VERSION,
    onlinePeerIds: globalEnabled && peersCompatible ? onlinePeerIds : [],
    network: globalEnabled ? stored.network ?? "offline" : "offline",
    friendState: stored.friendState ?? emptyFriendState(),
    mixStore,
    ...mixStoreViews(mixStore),
    libraryDeleted: stored.libraryDeleted ?? {},
    libraryPrunedBefore: stored.libraryPrunedBefore ?? 0,
    playlists,
    smartPlaylistsV1,
    radioStationsV1,
    playlistReadErrors: Object.keys(playlistReadErrors).length ? playlistReadErrors : undefined,
    aiSongs: readAiSongs(stored.aiSongs),
    recommendations: !globalEnabled || !peersCompatible ? [] : recommendations,
    settings,
  };
}

export function isStorageQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\bQUOTA_BYTES\b/.test(message);
}

export async function writeLocal(patch: Partial<LocalData>): Promise<Partial<LocalData>> {
  if (patch.peers !== undefined) {
    const peers = limitStoredPeers(patch.peers);
    if (peers !== patch.peers) {
      const stored = await readLocal();
      patch = { ...patch, peers,
        onlinePeerIds: (patch.onlinePeerIds ?? stored.onlinePeerIds).filter(id => Object.hasOwn(peers, id)),
        recommendations: recommendationsWithFriends(patch.library ?? stored.library, Object.values(peers), patch.friendState ?? stored.friendState) };
    }
  }
  const keys = (["playlists", "smartPlaylistsV1", "radioStationsV1"] as const).filter(key => Object.hasOwn(patch, key));
  if (keys.length) {
    const stored = await chrome.storage.local.get<Partial<LocalData>>(keys);
    for (const key of keys) {
      if (stored[key] === undefined) continue;
      try {
        if (key === "playlists") readPlaylistStore(stored[key]);
        else if (key === "smartPlaylistsV1") parseSmartPlaylists(stored[key]);
        else parseRadioStations(stored[key]);
      } catch (error) { throw new PlaylistReadError(key, error instanceof Error ? error.message : String(error)); }
    }
  }
  if (patch.peers !== undefined) patch = { ...patch, peersProtocol: PROTOCOL_VERSION };
  const values = Object.fromEntries(Object.entries(patch).filter(([key, value]) => key !== "playlistReadErrors" && value !== undefined));
  if (Object.keys(values).length) {
    try {
      await chrome.storage.local.set(values);
    } catch (error) {
      if (!isStorageQuotaError(error)) throw error;
      await chrome.storage.local.remove(["lyricsCache", "lyricsTranslationCache"]);
      try {
        await chrome.storage.local.set(values);
      } catch (retryError) {
        if (!isStorageQuotaError(retryError)) throw retryError;
        const clearedPeers = { peers: {}, peersProtocol: PROTOCOL_VERSION, recommendations: [], onlinePeerIds: [] };
        try {
          // Replace the cached GLOBAL state in the same write as the user's data.
          await chrome.storage.local.set({ ...values, ...clearedPeers });
        } catch (finalError) {
          throw isStorageQuotaError(finalError) ? error : finalError;
        }
        patch = { ...patch, ...clearedPeers };
      }
    }
  }
  const removed = Object.entries(patch).filter(([key, value]) => key !== "playlistReadErrors" && value === undefined).map(([key]) => key);
  if (removed.length) await chrome.storage.local.remove(removed);
  return patch;
}
