import type { ListenAction } from "../core/listen-together";
import type { SharedTrack, TasteProfile, Track } from "../core/types";
import type { RadioSeed } from "../core/radio";
import type { OverlayUi, Settings } from "./storage";
import type { AiMessage, AiStatus, AiTaskId } from "./ai-config";
import type { AiConsent } from "./ai-consent";
import type { AiRpcFailure } from "./ai-errors";
import type { MessageKey } from "./localized-message";
import type { FriendOffscreenCommand, FriendState, FriendTrack } from "./friends";
import type { MixCount } from "./mixes";
import type { Playlist } from "./playlists";
import type { EmbedEvent } from "./yt-embed";
import type { Consent, ConsentUpdate, GlobalMode } from "./consent";
import type { GlobalAiCatalogView, GlobalAiPreviewView, GlobalAiSong } from "./global-ai";
import type { SleepTimerRequest, SleepTimerView } from "./sleep-timer";
import type { SmartPlaylistRequest } from "./smart-playlist-messages";
import type { RadioStationRequest } from "./radio-station-messages";
import type { MoodPresetSource } from "./mood-presets";
import type { ListenDashboardRequest, ListenSync, ListenView } from "./listen";
import type { TrackCredits } from "./metadata";

export type NetworkStatus = "offline" | "connecting" | "online" | "error";
export type OffscreenNetworkReason = "global-joining" | "global-joined" | "global-left" | "global-join-failed"
  | "offscreen-start-failed" | "lock-unavailable" | "all-connections-lost";
export type FriendStatus = "starting" | "ready" | "error" | "unavailable";
export type PlaySource = "mix" | "library" | "recommendations" | `mix:${string}` | `playlist:${string}` | `smart-playlist:${string}` | MoodPresetSource;
export type PlayerCommand = "toggle" | "next" | "prev" | "like" | "seek" | "select" | "volume" | "mute" | "repeat" | "shuffle";
export type RepeatMode = "off" | "all" | "one";
export type QueueRequest =
  | { type: "queue-add"; tracks: Track[]; next?: boolean }
  | { type: "queue-remove"; index: number; revision?: string }
  | { type: "queue-select"; index: number; revision?: string }
  | { type: "queue-move"; from: number; to: number; revision?: string }
  | { type: "queue-clear"; revision?: string }
  | { type: "queue-state" };
export type QueueResult = { ok: true; queue: Track[]; queueIndex: number; revision: string; radio?: PlayerView["radio"] } | Extract<DashboardResult, { ok: false }>;
export type OverlayVisibilityRequest =
  | { type: "overlay-hide"; scope: "tab" }
  | { type: "overlay-unhide"; scope: "tab" };

export interface PlayerView {
  sleepTimer?: SleepTimerView;
  current?: { track: Track; liked: boolean; likedBy: number };
  preview?: GlobalAiPreviewView;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  queueIndex: number;
  queueLength: number;
  queueRevision?: string;
  repeat?: RepeatMode;
  shuffled?: boolean;
  sourceName?: string;
  playlistSource?: true;
  /** Set while a radio is playing. */
  radio?: { seed: RadioSeed; startedAt: number };
  /** Why the last radio ended on its own (no more tracks could be picked). */
  radioEnded?: { reason: "exhausted"; at: number };
  nearbyPeers: number;
  onlinePeers: number;
  network: NetworkStatus;
  needsGesture: boolean;
  /** The browser blocked playback that the listen-together host has started. */
  listenBlocked?: boolean;
  videoLookupFailed?: boolean;
  /** Waiting for YouTube tab playback confirmation. */
  preparing?: boolean;
  output?: "embed" | "tab" | "local";
  playbackTarget?: Settings["playbackTarget"];
  playerTabOpen?: boolean;
  panelOpen?: boolean;
  overlayEnabled: boolean;
  consentPending?: boolean;
  recommendationsEnabled?: boolean;
  allSitesEnabled?: boolean;
  /** 開発者向けの情報 (近くのピアの数など) を出すか。 */
  showDeveloperInfo?: boolean;
}

export type PlaybackRequestContext = { playbackTarget?: Settings["playbackTarget"]; windowId?: number };
export type PlaybackRequest = ({ type: "start-playback" } & PlaybackRequestContext) | { type: "open-player-tab" };

export type PanelInbound =
  | SleepTimerRequest
  | { type: "panel-ready" | "panel-hidden" }
  | { type: "panel-stopped"; generation: number }
  | { type: "panel-command"; cmd: PlayerCommand; value?: number }
  | { type: "panel-event"; generation: number; event: EmbedEvent };

export type PanelOutbound =
  | { type: "state"; state: PlayerView; queue: Track[] }
  | { type: "embed-load"; generation: number; videoId: string; position: number; playing?: boolean; volume?: number; muted?: boolean }
  | { type: "embed-command"; generation: number; cmd: "play" | "pause" | "seek" | "volume" | "mute"; value?: number }
  | { type: "embed-stop"; generation: number }
  | ({ type: "panel-result" } & DashboardResult);

export type OverlayInbound =
  | { type: "cmd"; cmd: PlayerCommand; value?: number }
  | { type: "open-dashboard"; welcome?: boolean }
  | { type: "add-current"; requestId?: number }
  | { type: "add-page"; liked?: boolean; requestId?: number; pageTarget?: string }
  | { type: "page-media"; pageTarget: string; media: PageMediaState }
  | { type: "page-artwork"; pageTarget: string; thumbnail: string }
  | { type: "page-command"; pageTarget: string; cmd: "play" | "pause" | "seek" | "focus"; value?: number }
  | { type: "add-page-url"; requestId?: number }
  | OverlayVisibilityRequest
  | { type: "overlay-ui"; overlayUi: OverlayUi; requestId: number };

/** Local-only media samples; never part of np-state, np-listened or wire tracks. */
export type PageMediaState = { available: false } | {
  available: true; playing: boolean; position: number; duration: number; seekable: boolean; rate: number;
};
export type PageMediaSample = PageMediaState & { sampledAt: number };
export type PageMediaCommand = { type: "page-media-command"; pageTarget: string;
  cmd: "validate" | "play" | "pause" | "seek"; value?: number };
export type PageMediaReply = { ok: true; media: PageMediaState } | { ok: false };

export interface OverlayPage {
  /** Opaque snapshot identity, bound to the source tab, document and song. */
  pageTarget?: string;
  remote?: true;
  media?: PageMediaSample;
  trackId?: string;
  /** Browser-supplied watch-page context, not the imported track's identity. */
  youtubePageKey?: string | null;
  site: string;
  title: string;
  artist: string;
  artwork?: string;
  /** Re-encoded local JPEG for another tab; do not load the provider URL there. */
  thumbnail?: string;
  album?: string;
  playing: boolean;
  inLibrary: boolean;
  liked: boolean;
}

/** Popup page snapshots use only the source's local thumbnail, even for its own tab. */
export type PopupPage = Pick<OverlayPage, "site" | "title" | "artist" | "remote" | "thumbnail" | "media" |
  "playing" | "inLibrary" | "liked"> & { pageTarget: string; trackId: string };

export interface OverlayState {
  type: "state";
  addedToLibrary?: boolean;
  urlTrackId?: string | null;
  state: PlayerView;
  siteHidden: boolean;
  tabHidden?: boolean;
  isPlayerTab?: boolean;
  overlayUi?: OverlayUi;
  page?: OverlayPage;
}

export type DashboardResult =
  | { ok: true }
  | {
    ok: false;
    error: string;
    errorCode?: MessageKey;
    errorParams?: (string | number)[];
    errorDetailCode?: MessageKey;
  };
export type AiSettingsUpdateResult = { ok: true; aiRevision: string; aiConsent?: AiConsent } | Extract<DashboardResult, { ok: false }>;
export type PopupSettings = Pick<Settings, "overlayEnabled" | "overlayHiddenSites" | "playbackTarget" |
  "autoImport" | "shareByDefault" | "aiTaggingEnabled"> & { aiConfigured: boolean; consent?: Consent; spotifyClientId?: string };
export type PopupStateResult = { ok: true; state: PlayerView; settings: PopupSettings; globalConnectingSince?: number; tabHidden: boolean; page?: PopupPage;
  playlists: { id: string; name: string; trackCount: number }[];
  spotify?: { connected: boolean; displayName?: string; clientId: string; error?: string } } |
  Extract<DashboardResult, { ok: false }>;
export type PopupRequest = { target: "background" } & (
  | SleepTimerRequest
  | PlaybackRequest
  | { type: "popup-state"; tabId?: number }
  | { type: "global-rejoin" }
  | { type: "popup-page-command"; tabId?: number; pageTarget: string; cmd: "play" | "pause" | "focus" }
  | { type: "popup-add-page"; tabId?: number; pageTarget: string; liked?: boolean }
  | { type: "spotify-connect" | "spotify-disconnect" | "spotify-import" }
  | ({ type: "popup-overlay"; tabId: number; visible: boolean } & ({ scope: "tab" } | { scope: "site"; host: string }))
  | { type: "settings-update"; settings: Partial<Omit<PopupSettings, "overlayHiddenSites" | "aiConfigured" | "consent">> }
  | ConsentUpdate
  | { type: "player-command"; cmd: PlayerCommand; value?: number }
  | { type: "radio-stop" }
  | ({ type: "play"; source: "mix" | `playlist:${string}` } & PlaybackRequestContext)
  | { type: "open-dashboard"; settings?: boolean | "privacy"; welcome?: boolean }
);
export type AiModelsResult = { ok: true; models: string[] } | AiRpcFailure;
export type OverlayVisibilityResult = {
  type: "overlay-visibility-result";
  request: OverlayVisibilityRequest["type"];
  scope: "tab";
} & ({ ok: true; changed: boolean } | Extract<DashboardResult, { ok: false }>);

export type OverlayOutbound = OverlayState | OverlayVisibilityResult
  | ({ type: "page-command-result" } & DashboardResult)
  | { type: "overlay-ui-saved"; requestId: number }
  | ({ type: "overlay-result"; requestId?: number } & ({ ok: true; alreadyAdded?: boolean } | Extract<DashboardResult, { ok: false }>));

export interface VideoMetadata {
  title: string;
  channel: string;
  keywords: string[];
  genre?: string;
}

export interface YoutubeState {
  type: "yt-state";
  videoId: string;
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  /** YouTube tab confirms playback has begun, even when paused was already false. */
  playing?: boolean;
  ad?: boolean;
  /** Older content scripts and recorded fixtures can include metadata. */
  meta?: VideoMetadata;
}

export type YoutubeInbound =
  | YoutubeState
  | { type: "yt-ended"; videoId: string; ad?: boolean }
  | { type: "yt-blocked" };

export interface NowPlayingMetadata {
  title: string;
  artist: string;
  album?: string;
  artwork?: string;
  spotifyId?: string;
}

export interface NowPlayingListened extends NowPlayingMetadata {
  type: "np-listened";
  eventId: string;
}

export type NowPlayingState =
  | ({ type: "np-state"; playing: boolean } & NowPlayingMetadata)
  | { type: "np-state"; cleared: true };

export interface NowPlayingResult {
  accepted: boolean;
}

export type YoutubeCommand = { type: "yt-observe"; active: boolean } | ({ type: "yt-cmd" } & (
  | { cmd: "play" | "pause" | "seek"; value?: number }
  | { cmd: "audio"; volume: number; muted: boolean }
));

export interface GlobalRejoinRequest {
  target: "offscreen";
  type: "global-rejoin";
  manual?: true;
}

export interface PublishMessage {
  target: "offscreen";
  type: "publish";
  nodeId: string;
  global?: GlobalMode;
  profile: TasteProfile;
  rev: number;
  tracks: SharedTrack[];
  globalAiSongs?: GlobalAiSong[];
  aiRoomId?: string;
  aiRoomIds?: string[];
  /** Effective local diagnostic opt-in, delivered with initial offscreen configuration. */
  diagnosticsEnabled?: true;
}

export interface AiRoomRequest {
  target: "offscreen";
  type: "ai-request";
  requestId: string;
  nodeId: string;
  roomId: string;
  messages: AiMessage[];
  model?: string;
  task?: AiTaskId;
  reasoningEffort?: string;
}

export interface AiRoomCancel {
  target: "offscreen";
  type: "ai-cancel";
  requestId: string;
}

export type AiRoomReply = { ok: true; content: string } | AiRpcFailure;

export type FriendOffscreenRequest = { target: "offscreen"; nodeId: string } & (
  | { type: "friend-command"; command: FriendOffscreenCommand }
  | { type: "friend-publish"; tracks: FriendTrack[]; rev: number }
  | { type: "friend-clear" }
);

export type OffscreenEvent = { target: "background"; nodeId?: string } & (
  | { type: "net-status"; status: NetworkStatus; reason?: OffscreenNetworkReason }
  | { type: "peer-hello"; id: string; profile: TasteProfile; rev: number; count: number }
  | { type: "peer-version"; id: string; version: number }
  | { type: "peer-list"; id: string; rev: number; tracks: SharedTrack[] }
  | { type: "peer-aoi"; id: string; nearby: boolean }
  | { type: "peer-left"; id: string }
  | GlobalAiCatalogView
  | { type: "offscreen-ready" }
  | { type: "offscreen-identity"; did: string }
  | { type: "friend-state"; state: FriendState }
  | { type: "friend-status"; status: FriendStatus }
  | { type: "listen-view"; view: ListenView | null; sync?: ListenSync }
  | { type: "listen-propose"; action: ListenAction }
  | ({ type: "ai-providers"; roomId: string } & Required<Pick<AiStatus, "providers" | "roomStatus">>)
);

export interface LibraryPatch {
  liked?: boolean;
  disliked?: boolean;
  shared?: boolean;
  friendHidden?: boolean;
  tags?: string[];
  /** Tags newly entered in the editor, excluding the values it displayed. */
  addedTags?: string[];
}

export type FriendDashboardRequest =
  | { type: "friend-create-invite" }
  | { type: "friend-preview-invite" | "friend-request"; inputId: string }
  | { type: "friend-revoke-invite" | "friend-approve" | "friend-reject"; id: string }
  | { type: "friend-remove"; did: string };

export type MixDashboardRequest =
  | { type: "mix-create"; members: string[]; count: MixCount }
  | { type: "mix-remake"; id: string }
  | { type: "mix-delete"; id: string }
  | { type: "mix-rename"; id: string; name: string };

export type PlaylistRequest =
  | { type: "playlist-create"; name: string; description?: string; tracks?: Track[] }
  | { type: "playlist-update"; id: string; name?: string; description?: string }
  | { type: "playlist-delete"; id: string }
  | { type: "playlist-restore"; playlist: Playlist; deletedAt: number }
  | { type: "playlist-add"; id: string; tracks: Track[] }
  | { type: "playlist-remove"; id: string; index: number }
  | { type: "playlist-reorder"; id: string; from: number; to: number }
  | { type: "playlist-save-mix"; mixId: string }
  | { type: "playlist-duplicate"; id: string };

/** Text-to-playlist. The request text lives only in the dashboard and this message; it is never stored. */
export type TextPlaylistRequest =
  | { type: "text-playlist-generate"; requestId: string; input: string; count: number;
    /** The destination and AI settings revision shown on the confirmation screen. */
    consentTarget: string; aiRevision: string;
    /** Library size and candidate count shown on the confirmation screen. */
    libraryCount: number; sentCount: number }
  | { type: "text-playlist-cancel"; requestId: string }
  | { type: "text-playlist-save"; name: string; description: string; tracks: Track[] };

export type TextPlaylistProposalResult = { ok: true; requestId: string; title: string; description: string; tracks: Track[] };
export type TextPlaylistSaveResult = { ok: true; id: string; dropped: number };
/** `complete` is true when the credits are final and saved, so asking again returns them without a request. */
/** `trackId` is set when enrichment merged entries and changed the track ID. */
export type EnrichResult = { ok: true; trackId?: string } | Extract<DashboardResult, { ok: false }>;
export type TrackCreditsResult = { ok: true; credits: TrackCredits; complete: boolean } | Extract<DashboardResult, { ok: false }>;

export type PlaylistPickerRequest =
  | { type: "playlist-list"; track?: Track; page?: false }
  | { type: "playlist-list"; page: true; trackId: string; pageTarget?: string; tabId?: number }
  | { type: "playlist-add-page"; id: string; trackId: string; pageTarget?: string; tabId?: number }
  | { type: "playlist-create-page"; name: string; trackId: string; pageTarget?: string; tabId?: number }
  | Extract<PlaylistRequest, { type: "playlist-create" | "playlist-add" }>;

export type PlaylistMutationResult = { ok: true; id: string; deletedAt?: number; playlist?: Playlist };
export type PlaylistListResult = { ok: true; playlists: { id: string; name: string; containsTrack: boolean }[] }
  | Extract<DashboardResult, { ok: false }>;

export type DashboardRequest = { target: "background" } & (
  | { type: "global-rejoin" }
  | SleepTimerRequest
  | QueueRequest
  | PlaybackRequest
  | FriendDashboardRequest
  | ListenDashboardRequest
  | MixDashboardRequest
  | PlaylistRequest
  | TextPlaylistRequest
  | SmartPlaylistRequest
  | RadioStationRequest
  | ({ type: "friend-play"; did: string; trackId: string } & PlaybackRequestContext)
  | ({ type: "radio-start"; seed: RadioSeed } & PlaybackRequestContext)
  | { type: "radio-stop" }
  | { type: "library-add"; url?: string; tags?: string[]; track?: Track; liked?: boolean; submissionId?: string }
  | { type: "playback-retry-link"; trackId: string; url: string }
  | { type: "library-update"; trackId: string; patch: LibraryPatch }
  | { type: "library-remove"; trackId: string }
  | { type: "enrich"; trackId: string }
  /** Credits of one library track. `cachedOnly` answers from the cache and never sends a request. */
  | { type: "track-credits"; trackId: string; cachedOnly?: true }
  | ({ type: "play"; source: PlaySource; index?: number; trackId?: string; shuffle?: boolean } & PlaybackRequestContext)
  | { type: "settings-update"; settings: Partial<Settings>; aiApprovals?: string[]; aiRevision?: string }
  | { type: "beat-lock-high-score" }
  | { type: "beat-lock-save-high-score"; score: number; generation: string }
  | ConsentUpdate
  | { type: "overlay-hide" | "overlay-unhide"; scope: "site"; host: string }
  | { type: "ai-probe-mistl"; consent?: true; aiRevision?: string }
  | { type: "ai-models"; baseUrl: string; apiKey?: string; consent?: true; aiRevision?: string }
  | { type: "ai-tag-now" }
  | { type: "spotify-connect" }
  | { type: "spotify-disconnect" }
  | { type: "spotify-import" }
  | { type: "clear-data" }
  /** Erases the on-device listening log only; recording restarts now. */
  | { type: "listening-log-clear" }
);
