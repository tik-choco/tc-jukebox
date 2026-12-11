import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { classifyLibraryUrl, type LibraryAddDetailsFailure, type LibraryAddError, type LibraryAddResult } from "../shared/library-add";
import { GlobalConnectionNotice, useGlobalConnection } from "../shared/global-connection-notice";
import { Heart, Music } from "lucide";
import { Icon } from "../shared/icons";
import { Odometer } from "../shared/odometer";
import { SlidingSelection } from "./sliding-selection";
import { MotionIcon } from "../shared/motion-icon";
import { confirmDialog } from "../shared/confirm-dialog";
import { installTheme } from "../shared/theme-runtime";
import { BrandLogo } from "../shared/brand";
import { PlayerBar } from "./player-bar";
import { NowPlaying } from "./now-playing";
import { LyricsSettings, LyricsTranslationSettings } from "./lyrics-settings";
import { NetworkDiagnosticsPanel } from "./network-diagnostics";
import { PeerVersionCounts } from "./peer-versions";
import { AboutSection } from "./about";
import { AppearanceSettings } from "./appearance-settings";
import type { PlayerView } from "../shared/messages";
import { QueueTrackActions } from "./queue-track-actions";
import { ListeningSummaryPanel } from "./listening-summary";
import { openDashboardQueue } from "./queue-dialog";
import { useUndoDelete } from "./undo-delete";
import { render, type VNode } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { normalizeTag, normalizeTags, tasteProfile, trackPosition } from "../core/features";
import { sanitizeArtwork } from "../core/protocol";
import { peerSimilarities } from "../core/recommender";
import { RecommendationEmpty, getRecommendationEmptyReason } from "./recommendation-empty";
import type { LibraryEntry, PeerState, Track, Vec3 } from "../core/types";
import type { DashboardRequest, DashboardResult, EnrichResult, LibraryPatch, PlaylistMutationResult } from "../shared/messages";
import { defaultSettings, displayNameOrDefault, normalizeOverlaySite, readLocal } from "../shared/storage";
import { formatRecommendationReason } from "../shared/recommendation-reasons";
import { isAiSongTrack, playerTrackArtist } from "../shared/ai-songs";
import { createCreditsStore, TrackCreditsDetails } from "./track-credits";
import type { LocalData, Settings } from "../shared/storage";
import { ConsentPanel } from "./onboarding";
import { hasRestrictedSpotifyMetadata } from "../shared/spotify-metadata";
import { isSpotifyEnabled } from "../shared/spotify-config";
import { SpotifySettings } from "../shared/spotify-settings";
import { AiSettingsPanel } from "./ai-settings";
import { formatAiError, MistlOriginNotAllowedError, MISTL_ORIGIN_HELP_HREF, MISTL_ORIGIN_NOT_ALLOWED } from "../shared/ai-errors";
import { VaultSettingsPanel } from "./vault-settings";
import { FriendsPanel } from "./friends";
import { ListenInvites, ListenPanel, useListenView } from "./listen";
import { canStartRadio } from "../core/radio";
import type { RadioSeed } from "../core/radio";
import { createRadioEndedNotice, listenFollowing, radioCandidateSources, radioName, withRadioFilter } from "../shared/radio";
import { radioStationList } from "../shared/radio-stations";
import type { RadioStationResult } from "../shared/radio-station-messages";
import { MOOD_PRESETS } from "../shared/mood-presets";
import { MixesPanel } from "./mixes";
import { PlaylistsPanel } from "./playlists";
import { AiSongsPanel } from "./ai-songs";
import type { GlobalAiOffer, GlobalAiCatalogView } from "../shared/global-ai";
import { PlaylistPicker } from "./playlist-picker";
import type { PlaylistSend } from "./playlist-picker";
import type { SmartMutationResult } from "../shared/smart-playlist-messages";
import { Home } from "./home";
import { LibraryBrowser } from "./library-browser";
import { SimilarTracks } from "./similar-tracks";
import { emptyFriendState } from "../shared/friends";
import type { FriendReply } from "../shared/friends";
import { emptyPlaylists } from "../shared/playlists";
import { isListeningLogKey } from "../core/listening-log";
import "./style.css";
import "./discovery.css";

const defaults: LocalData = {
  library: [], peers: {}, recommendations: [], friendState: emptyFriendState(), mixes: [], mixTracks: {}, playlists: emptyPlaylists(),
  settings: defaultSettings, player: { queue: [], queueIndex: -1, source: "mix" }, onlinePeerIds: [], network: "offline",
};
const tabs = [
  "onboardingWelcome", "dashboardHome", "dashboardNowPlaying", "dashboardLibrary",
  "dashboardRecommendations", "dashboardFriends", "dashboardMixes", "dashboardPlaylists",
  "dashboardSummary", "dashboardCompose", "dashboardPeers", "dashboardTasteMap", "dashboardSettings",
] as const;
type Tab = typeof tabs[number];
type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
type Command = WithoutTarget<DashboardRequest>;
type OverlayFocus = { host?: string; request: number };
const settingsTabs = [
  { id: "general", message: "dashboardSettingsGeneral" },
  { id: "appearance", message: "dashboardSettingsAppearance" },
  { id: "privacy", message: "dashboardSettingsPrivacy" },
  { id: "integrations", message: "dashboardSettingsIntegrations" },
  { id: "ai", message: "dashboardSettingsAi" },
  { id: "backup", message: "dashboardSettingsBackup" },
  { id: "advanced", message: "dashboardSettingsAdvanced" },
] as const;
type SettingsTab = typeof settingsTabs[number]["id"];

function countAffixes(key: "dashboardNearbyCount" | "dashboardTrackCount" | "dashboardSharedCount") {
  const [prefix, suffix] = t(key).split("$1");
  return { prefix, suffix };
}

function withLink(key: "dashboardMetadataHelp" | "dashboardDefaultSharingHelp" | "dashboardVaultAccessHelp", link: VNode) {
  const [before, after] = t(key).split("$1");
  return <>{before}{link}{after}</>;
}

function settingsTabFromHash(): SettingsTab | undefined {
  if (location.hash === MISTL_ORIGIN_HELP_HREF) return "ai";
  return settingsTabs.find(item => location.hash === `#settings/${item.id}`)?.id;
}

function consumeWelcomeHash(): boolean {
  if (location.hash !== "#welcome") return false;
  history.replaceState(history.state, "", location.pathname + location.search);
  return true;
}

function overlayFocusFromHash(): OverlayFocus | undefined {
  const prefix = "#settings-overlay-site=";
  let focus: OverlayFocus;
  if (location.hash === "#settings-overlay") focus = { request: 0 };
  else if (location.hash.startsWith(prefix)) {
    try { focus = { host: decodeURIComponent(location.hash.slice(prefix.length)), request: 0 }; } catch { return; }
  } else return;
  history.replaceState(history.state, "", location.pathname + location.search + "#settings/general");
  return focus;
}

function App() {
  const [data, setData] = useState(defaults);
  const deletion = useUndoDelete();
  const [globalAiSongs, setGlobalAiSongs] = useState<GlobalAiOffer[]>([]);
  const [overlayFocus, setOverlayFocus] = useState(overlayFocusFromHash);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(() => settingsTabFromHash() ?? "general");
  const [tab, setTab] = useState<Tab | undefined>(() => consumeWelcomeHash() ? "onboardingWelcome" : overlayFocus || settingsTabFromHash() ? "dashboardSettings" : location.hash === "#now-playing" ? "dashboardNowPlaying" : undefined);
  const [showFirstSong, setShowFirstSong] = useState(false);
  const settingsFocusTarget = useRef<"tab" | "panel">();
  useEffect(() => {
    if (tab !== "dashboardSettings" || !settingsFocusTarget.current) return;
    const target = settingsFocusTarget.current;
    settingsFocusTarget.current = undefined;
    document.getElementById(`settings-${target}-${settingsTab}`)?.focus({ preventScroll: target === "tab" });
  }, [tab, settingsTab]);
  const openSettings = (selected: SettingsTab = settingsTab) => {
    setSettingsTab(selected);
    setTab("dashboardSettings");
    location.hash = `settings/${selected}`;
  };
  const openPage = (selected: Tab) => {
    if (selected === "dashboardSettings") { openSettings(); return; }
    setTab(selected);
    if (location.hash.startsWith("#settings")) history.replaceState(history.state, "", location.pathname + location.search);
  };
  const libraryUrlInput = useRef<HTMLInputElement>(null);
  const focusLibraryUrl = useRef(false);
  useEffect(() => {
    if (tab !== "dashboardLibrary" || !focusLibraryUrl.current) return;
    focusLibraryUrl.current = false;
    libraryUrlInput.current?.focus();
  }, [tab]);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (tab !== "dashboardNowPlaying") return;
    window.scrollTo({ top: 0, behavior: "instant" });
    heading.current?.focus({ preventScroll: true });
  }, [tab]);
  const [playerState, setPlayerState] = useState<PlayerView>();
  const [similar, setSimilar] = useState<Track>();
  const [status, setStatus] = useState<{ text: string; error?: true; duration?: number }>();
  const onAiSettingsSaved = useCallback(() => setStatus({ text: t("dashboardAiSaved"), duration: 2400 }), []);
  const onAiOriginCopied = useCallback(() => setStatus({ text: t("dashboardCopied"), duration: 2400 }), []);
  const [pending, setPending] = useState(0);
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    if (!status?.text) return;
    const timer = setTimeout(() => setStatus(undefined), status.duration ?? 8000);
    return () => clearTimeout(timer);
  }, [status]);
  const showNotice = useCallback((text: string) => setStatus({ text }), []);
  const listenView = useListenView();
  const radioEnded = useRef(createRadioEndedNotice());
  useEffect(() => {
    void radioEnded.current(playerState?.radioEnded).then(show => { if (show) setStatus({ text: t("radioEnded") }); });
  }, [playerState?.radioEnded?.at]);
  const [enriching, setEnriching] = useState<string>();
  const creditsStore = useMemo(() => createCreditsStore(), []);
  // Credits shown for the previous consent or data are dropped when setup changes, is withdrawn or data is erased.
  useEffect(() => creditsStore.reset(), [creditsStore, data.consent?.decidedAt, data.consent?.global]);
  const [url, setUrl] = useState("");
  const [tags, setTags] = useState("");
  const [submittedAddError, setAddError] = useState<LibraryAddError | "duplicate">();
  const firstSongInput = data.library.length === 0 ? classifyLibraryUrl(url) : undefined;
  const addError = submittedAddError ??
    (firstSongInput?.kind === "error" && firstSongInput.error === "youtubeVideo" ? "youtubeVideo" : undefined);
  const [duplicateTrackId, setDuplicateTrackId] = useState<string>();
  const [shownTrack, setShownTrack] = useState<{ id: string }>();
  const submission = useRef<{ id: string; url: string; tags: string; detailsFailed?: boolean; tagsEdited?: boolean }>();
  const addingUrl = useRef(false);

  const reportAddError = (error: LibraryAddError | "duplicate") => {
    setAddError(error);
    libraryUrlInput.current?.focus();
  };

  useEffect(() => {
    const onDetailsFailure = (message: LibraryAddDetailsFailure) => {
      const current = submission.current;
      if (message?.type !== "library-add-details-failed" || !current || current.id !== message.submissionId || current.detailsFailed) return;
      current.detailsFailed = true;
      setUrl(current.url);
      if (!current.tagsEdited) setTags(current.tags);
      setStatus(undefined);
      reportAddError("detailsPending");
    };
    chrome.runtime.onMessage?.addListener(onDetailsFailure);
    return () => chrome.runtime.onMessage?.removeListener(onDetailsFailure);
  }, []);

  async function addLibraryUrl(playAfterSave = false) {
    if (addingUrl.current) return;
    setAddError(undefined);
    setDuplicateTrackId(undefined);
    const input = classifyLibraryUrl(url);
    if (input.kind === "error") {
      reportAddError(input.error);
      return;
    }
    const current = { id: crypto.randomUUID(), url, tags };
    submission.current = current;
    addingUrl.current = true;
    setPending(value => value + 1);
    setStatus(undefined);
    try {
      const reply: LibraryAddResult | undefined = await chrome.runtime.sendMessage({
        target: "background", type: "library-add", url: input.url, tags: parseTags(tags), submissionId: current.id,
      });
      if (submission.current !== current) return;
      if (!reply) reportAddError("connection");
      else if (!reply.ok) {
        if (reply.libraryAddError === "duplicate") setDuplicateTrackId(reply.trackId);
        reportAddError(reply.libraryAddError ?? "save");
      } else {
        if (!submission.current.detailsFailed) {
          setUrl("");
          if (!submission.current.tagsEdited) setTags("");
          setStatus({ text: t("libraryAddSuccess") });
        }
        if (playAfterSave && input.kind === "youtube") play("library", `yt:${input.id}`);
      }
    } catch {
      if (submission.current === current) reportAddError("connection");
    } finally {
      addingUrl.current = false;
      setPending(value => value - 1);
    }
  }
  useEffect(() => {
    if (!chrome.runtime.connect) return;
    let current: chrome.runtime.Port | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    function connect() {
      let port: chrome.runtime.Port;
      try { port = chrome.runtime.connect({ name: "global-ai-catalog" }); } catch { return; }
      current = port;
      port.onMessage.addListener((message: GlobalAiCatalogView) => {
        if (current === port && message.type === "global-ai-catalog") setGlobalAiSongs(message.songs);
      });
      port.onDisconnect.addListener(() => {
        if (current !== port) return;
        current = undefined;
        setGlobalAiSongs([]);
        reconnect = setTimeout(connect, 1000);
      });
    }
    connect();
    return () => {
      clearTimeout(reconnect);
      const port = current;
      current = undefined;
      port?.disconnect();
    };
  }, []);
  useEffect(() => {
    const focusSettings = (host?: string) => {
      setOverlayFocus(previous => ({ host, request: (previous?.request ?? 0) + 1 }));
      setSettingsTab("general");
      setTab("dashboardSettings");
    };
    const hashChanged = () => {
      if (location.hash === "#now-playing") { setTab("dashboardNowPlaying"); return; }
      if (consumeWelcomeHash()) { setTab("onboardingWelcome"); return; }
      const target = overlayFocusFromHash();
      if (target) { focusSettings(target.host); return; }
      const selected = settingsTabFromHash();
      if (selected) {
        const active = document.activeElement;
        settingsFocusTarget.current = location.hash === MISTL_ORIGIN_HELP_HREF ? undefined
          : active?.tagName === "A" ? "panel" : active?.closest('.settings-tabs [role="tab"]') ? "tab" : undefined;
        setSettingsTab(selected);
        setTab("dashboardSettings");
        return;
      }
      setTab(current => current === "dashboardSettings" ? data.consent ? "dashboardHome" : "onboardingWelcome" : current);
    };
    window.addEventListener("hashchange", hashChanged);
    return () => window.removeEventListener("hashchange", hashChanged);
  }, [data.consent !== undefined]);
  const friendSend = useCallback(async (message: Command): Promise<FriendReply | undefined> => {
    setPending(value => value + 1);
    setStatus(undefined);
    try {
      const reply: FriendReply | undefined = await chrome.runtime.sendMessage({ target: "background", ...message, ...(["play", "friend-play", "start-playback", "radio-start", "radio-station-start"].includes(message.type) ? { playbackTarget: data.settings.playbackTarget } : {}) });
      if (!reply) throw new Error(t("dashboardNoResponse"));
      if (!reply.ok) throw new Error(formatAppError(reply, "dashboardFailed"));
      setStatus({ text: t("dashboardDone") });
      return reply;
    } catch (error) {
      setStatus({ text: formatAppError(error, "dashboardFailed"), error: true });
    } finally { setPending(value => value - 1); }
  }, [data.settings.playbackTarget]);

  useEffect(() => {
    let active = true;
    let latestLoad = 0;
    const load = async () => {
      const request = ++latestLoad;
      const stored = await readLocal();
      if (active && request === latestLoad) {
        setData(stored);
        setTab(current => current ?? (stored.consent ? "dashboardHome" : "onboardingWelcome"));
      }
    };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      // A play logged on the device alone does not change anything this page reads.
      const keys = Object.keys(changes);
      if (area === "local" && !(keys.length && keys.every(isListeningLogKey))) void load().catch(() => setStatus({ text: t("dashboardLoadFailed"), error: true }));
    };
    chrome.storage.onChanged.addListener(changed);
    void load().catch(() => setStatus({ text: t("dashboardLoadFailedReload"), error: true }));
    return () => { active = false; chrome.storage.onChanged.removeListener(changed); };
  }, []);

  const send = useCallback(async (message: Command | { type: "ai-song-play"; id: string }, success = t("dashboardSaved"), result?: (reply: Parameters<NonNullable<Parameters<PlaylistSend>[2]>>[0] & { trackId?: string }) => void) => {
    setPending(value => value + 1);
    setStatus(undefined);
    try {
      const reply: (DashboardResult | EnrichResult | PlaylistMutationResult | SmartMutationResult | RadioStationResult) | undefined = await chrome.runtime.sendMessage({ target: "background", ...message, ...(["play", "friend-play", "start-playback", "radio-start", "radio-station-start"].includes(message.type) ? { playbackTarget: data.settings.playbackTarget } : {}) });
      if (!reply) throw new Error(t("dashboardNoResponse"));
      if (!reply.ok) throw new Error(formatAppError(reply, "dashboardFailed"));
      setStatus({ text: success });
      if (message.type === "clear-data") {
        creditsStore.reset();
        setShowFirstSong(false);
        setTab("onboardingWelcome");
        history.replaceState(history.state, "", location.pathname + location.search);
      }
      result?.({
        playlist: "playlist" in reply ? reply.playlist : undefined,
        smartPlaylist: "smartPlaylist" in reply ? reply.smartPlaylist : undefined,
        deletedAt: "deletedAt" in reply ? reply.deletedAt : undefined,
        trackId: "trackId" in reply ? reply.trackId : undefined,
        stationName: "existing" in reply && reply.existing ? reply.stationName : undefined,
      });
      return true;
    } catch (error) {
      setStatus({ text: formatAppError(error, "dashboardFailed"), error: true });
      return false;
    } finally { setPending(value => value - 1); }
  }, [data.settings.playbackTarget]);
  const peers = Object.values(data.peers);
  const consentPending = !data.consent;
  const globalEnabled = !!data.consent && data.consent.global !== "off";
  const visibleLibrary = useMemo(() => {
    if (!deletion.hidden.length) return data.library;
    const hidden = new Set(deletion.hidden);
    return data.library.filter(entry => !hidden.has(`library:${entry.track.id}`));
  }, [data.library, deletion.hidden]);
  const visibleMixes = useMemo(() => data.mixes.filter(mix => !deletion.hidden.includes(`mix:${mix.id}`)), [data.mixes, deletion.hidden]);
  const mixAvailable = visibleLibrary.some(entry => entry.liked);
  const savedSong = mixAvailable ? undefined : visibleLibrary.find(({ track }) => track.youtubeId || track.localAudioId);
  const globalConnection = useGlobalConnection(data.consent, data.network, data.globalConnectingSince);
  const showGlobalConnection = globalConnection === "connecting" || globalConnection === "failed-or-stalled";
  const recommendationEmptyReason = getRecommendationEmptyReason({ consent: data.consent, library: visibleLibrary, recommendations: data.recommendations, onlinePeerIds: data.onlinePeerIds });
  const retryGlobalConnection = () => void send({ type: "global-rejoin" }, "");
  const following = listenFollowing(listenView);
  const tasteRadioAvailable = useMemo(() => canStartRadio({ seed: { kind: "taste" }, ...radioCandidateSources({
    library: visibleLibrary, recommendations: data.recommendations, consent: data.consent, friendState: data.friendState,
  }) }), [visibleLibrary, data.recommendations, data.consent, data.friendState]);
  // Checked the same way as the taste radio, only while the playlists page shows the preset cards.
  const presetRadioAvailable = useMemo(() => {
    if (tab !== "dashboardPlaylists") return {};
    const sources = radioCandidateSources({ library: visibleLibrary, recommendations: data.recommendations, consent: data.consent, friendState: data.friendState });
    return Object.fromEntries(MOOD_PRESETS.map(preset => {
      const seed = { kind: "preset" as const, id: preset.id };
      return [preset.id, canStartRadio({ seed, ...withRadioFilter(seed, sources) })];
    }));
  }, [tab, visibleLibrary, data.recommendations, data.consent, data.friendState]);
  const startRadio = (seed: RadioSeed) => void send({ type: "radio-start", seed }, t("radioStarted"));
  const radioStations = useMemo(() => radioStationList(data.radioStationsV1)
    .filter(station => !deletion.hidden.includes(`radio-station:${station.id}`)), [data.radioStationsV1, deletion.hidden]);
  // Saving the same starting point again points to the station already saved instead of creating a copy.
  const saveRadioStation = (seed: RadioSeed) => void send({ type: "radio-station-save", seed, name: radioName(seed) }, t("radioStationSaved"), reply => {
    if (reply.stationName !== undefined) setStatus({ text: t("radioStationAlreadySaved", reply.stationName) });
  });
  const stationsUsable = !data.playlistReadErrors?.radioStationsV1;
  const openLibraryAdd = () => {
    focusLibraryUrl.current = true;
    openPage("dashboardLibrary");
  };
  const openPrivacy = () => {
    settingsFocusTarget.current = "panel";
    openSettings("privacy");
  };
  const enrich = async (trackId: string) => {
    setEnriching(trackId);
    let currentId = trackId;
    try {
      const done = await send({ type: "enrich", trackId }, t("dashboardMetadataUpdated"), reply => { currentId = reply.trackId ?? trackId; });
      // "Fill in track info" also starts the credit lookup; this waits for it from the cache without a new lookup.
      // A failed fill-in may still have merged entries under an unknown ID, so every row is checked again.
      if (done) void creditsStore.refreshCached(currentId);
      else creditsStore.reset();
    } finally { setEnriching(undefined); }
  };
  const play = (source: "library" | "recommendations" | "mix", trackId?: string) => void send({ type: "play", source, trackId }, t("dashboardPlaybackStarted"));
  const update = (trackId: string, patch: LibraryPatch) => void send({ type: "library-update", trackId, patch });
  const updateTags = (entry: LibraryEntry, value: string) => {
    const tags = parseTags(value);
    const previous = entry.track.tags;
    if (tags.join(",") === previous.join(",")) return;
    const displayed = new Set(previous.map(normalizeTag));
    update(entry.track.id, { tags, addedTags: tags.filter(tag => !displayed.has(tag)) });
  };
  const addTrack = (track: Track, liked = false) => void send({ type: "library-add", track, liked }, t("dashboardAddedToLibrary"));
  /** `radio` adds the radio entries of the track menu: "track" for this track only, "artist" for both. */
  const playlistAction = (track: Track, radio?: "track" | "artist") => <><QueueTrackActions track={track} pending={pending > 0} send={send}
    radio={radio && { artist: radio === "artist", following }} /><PlaylistPicker track={track} library={data.library} playlists={data.playlists} pending={pending > 0} send={send} /></>;
  const statusText = enriching ? t("dashboardUpdatingMetadata") : pending ? t("dashboardWorking") : status?.error ? undefined : status?.text;

  const libraryAddForm = (
    <form class={tab === "dashboardHome" ? "add-form" : "add-form panel"} noValidate onSubmit={event => {
      event.preventDefault();
      void addLibraryUrl();
    }}>
      <label>{t(isSpotifyEnabled() ? "dashboardTrackUrl" : "dashboardTrackUrlNoSpotify")}<input ref={libraryUrlInput} required type="url" value={url}
        aria-describedby={addError ? "library-add-error" : undefined}
        aria-invalid={addError && addError !== "detailsPending" ? true : undefined}
        onInput={event => {
          submission.current = undefined;
          setUrl(event.currentTarget.value);
          setAddError(undefined);
          setDuplicateTrackId(undefined);
        }} placeholder="https://www.youtube.com/watch?v=…" /></label>
      {addError && <div class="library-add-feedback">
        <p id="library-add-error" role="alert" class="status-error">{t(!isSpotifyEnabled() && (addError === "empty" || addError === "unsupportedSite") ? `libraryAdd_${addError}NoSpotify` : `libraryAdd_${addError}`)}</p>
        {duplicateTrackId && <button type="button" class="text" onClick={() => {
          if (tab === "dashboardHome") openPage("dashboardLibrary");
          setShownTrack({ id: duplicateTrackId });
        }}>
          {t("libraryAddShowExisting")}
        </button>}
      </div>}
      <label>{t("dashboardTags")}<input value={tags} onInput={event => {
        if (submission.current) submission.current.tagsEdited = true;
        setTags(event.currentTarget.value);
      }} placeholder={t("dashboardTagsExample")} /></label>
      <div class="actions library-add-actions">
        <button class="filled" disabled={pending > 0} type="submit" aria-describedby="library-add-metadata">{t("dashboardAddTrack")}</button>
        {data.library.length === 0 && <button class="tonal" disabled={pending > 0 || firstSongInput?.kind !== "youtube"}
          type="button" aria-describedby="library-add-metadata" onClick={() => void addLibraryUrl(true)}>{t("dashboardAddAndPlay")}</button>}
      </div>
      <p id="library-add-metadata" class="description">{t("dashboardManualMetadata")}</p>
    </form>
  );

  return <div class="app-shell">
    <aside class="sidebar glass">
      <a class="brand" href="dashboard.html" aria-label={t("dashboardBrandHome")}>
        <BrandLogo variant="wordmark" />
        <BrandLogo variant="mark" />
      </a>
      <nav class="motion-nav" aria-label={t("dashboardMainMenu")}><SlidingSelection selected={tab} selector='[aria-current="page"]' variant="pill" />{tabs.map(name => <button type="button" key={name} class={tab === name ? "nav-item active" : "nav-item"} aria-current={tab === name ? "page" : undefined} onClick={() => openPage(name)}>{t(name)}</button>)}</nav>
      <div class="sidebar-summary" aria-live="polite"><span class={`connection-dot ${data.network}`} aria-hidden="true" />{data.network === "online" ? (data.settings.showDeveloperInfo ? <Odometer value={peers.filter(peer => peer.nearby && data.onlinePeerIds.includes(peer.id)).length} {...countAffixes("dashboardNearbyCount")} /> : t("dashboardOnline")) : data.network === "connecting" ? t("dashboardConnecting") : data.network === "error" ? t("dashboardConnectionError") : t("dashboardOffline")}</div>
      {tab === "dashboardPeers" && data.settings.showDeveloperInfo && <PeerVersionCounts />}
    </aside>
    <main>
      <header class="page-header"><h1 ref={heading} tabIndex={tab === "dashboardNowPlaying" ? -1 : undefined}>{tab ? t(tab) : "TC Jukebox"}</h1>{tab !== "dashboardNowPlaying" && <><button class="tonal" disabled={pending > 0 || starting || playerState?.preparing} onClick={() => {
        setStarting(data.settings.playbackTarget === "tab" && !playerState?.playing && !playerState?.preview && !playerState?.current?.track.localAudioId);
        void send({ type: "start-playback" }, t("dashboardPlaybackRequested")).finally(() => setStarting(false));
      }}>{starting || playerState?.preparing ? t("dashboardPreparingYouTube") : t("dashboardPlay")}</button><button class="text" type="button" aria-label={t("dashboardOpenQueue")} onClick={openDashboardQueue}>{t("dashboardQueue")}</button></>}<span class="user-name">{displayNameOrDefault(data.settings.displayName)}</span></header>
      {consentPending && tab && tab !== "onboardingWelcome" && tab !== "dashboardSettings" && <div class="notice panel"><p>{t("dashboardSetupNotice")}</p><button onClick={() => openPage("onboardingWelcome")}>{t("dashboardChoosePreferences")}</button></div>}
      {!consentPending && data.friendState?.listenInvites && <ListenInvites state={data.friendState} pending={pending > 0} send={friendSend} />}
      {tab === "onboardingWelcome" && <ConsentPanel consent={data.consent} pending={pending > 0} send={async (request, success) => {
        const saved = await send(request, success);
        if (saved) {
          if (consentPending) setShowFirstSong(true);
          setTab("dashboardHome");
        }
        return saved;
      }} />}
      <div role="status" aria-live="polite" class={enriching || pending ? "status" : "status snackbar"}>{statusText && <span class="snackbar-message">{statusText}</span>}</div>
      {status?.error && status.text && <div role="alert" class="status-error">{status.text}</div>}
      {(tab === "dashboardLibrary" || tab === "dashboardMixes") && data.aiStatus?.errorCode === MISTL_ORIGIN_NOT_ALLOWED &&
        <div role="status" class="status-error">{formatAiError(new MistlOriginNotAllowedError())} <a href={MISTL_ORIGIN_HELP_HREF}>{t("aiErrorOriginHelp")}</a></div>}

      {(tab === "dashboardHome" || tab === "dashboardRecommendations" && recommendationEmptyReason === "noTaste" || tab === "dashboardPeers" && !peers.length) &&
        <GlobalConnectionNotice state={globalConnection} pending={pending > 0}
          onRetry={retryGlobalConnection} />}
      {deletion.notice}
      {tab === "dashboardNowPlaying" && <NowPlaying state={playerState} library={visibleLibrary} recommendations={data.recommendations} send={send} following={following}
        saveRadio={stationsUsable ? saveRadioStation : undefined} />}
      {tab === "dashboardHome" && <Home library={visibleLibrary} mixes={visibleMixes} mixTracks={data.mixTracks} playlists={data.playlists}
        smartPlaylistsV1={data.smartPlaylistsV1} aiSongs={data.aiSongs} pending={pending > 0} send={send} showFirstSong={showFirstSong}
        radio={{ available: tasteRadioAvailable, following, start: () => startRadio({ kind: "taste" }),
          stations: radioStations,
          startStation: id => void send({ type: "radio-station-start", id }, t("radioStarted")),
          renameStation: (id, name) => send({ type: "radio-station-rename", id, name }, t("radioStationRenamed")),
          deleteStation: station => deletion.remove(`radio-station:${station.id}`, station.name,
            () => send({ type: "radio-station-delete", id: station.id }, t("radioStationDeleted"))) }}
        play={request => void send(request, t("dashboardPlaybackStarted"))} openLibraryAdd={openLibraryAdd} openPrivacy={openPrivacy}
        addForm={!consentPending && data.library.length === 0 ? libraryAddForm : undefined}
        recommendations={recommendationEmptyReason ? defaults.recommendations : data.recommendations} consent={data.consent}
        previousVisit={data.homeVisit} friendLibraries={data.friendState.libraries}
        enableAutoImport={data.consent ? () => void send({ type: "consent-update", global: data.consent!.global, autoImport: true, allSites: false },
          t("homeAutoImportEnabled")) : undefined} />}
      {tab === "dashboardLibrary" && <>
        {libraryAddForm}
        <LibraryBrowser library={visibleLibrary} shownTrack={shownTrack} clearShownTrack={() => setShownTrack(undefined)} mixAction={<button class="motion-press" disabled={!mixAvailable} aria-describedby={mixAvailable ? undefined : "library-mix-help"} onClick={() => play("mix")}>{t("dashboardPlayMix")}</button>} help={<>
          {!mixAvailable && <p id="library-mix-help" class="description">{t("dashboardMixHelp")}</p>}
          {visibleLibrary.length > 0 && <p id="metadata-destinations" class="description">{t("dashboardMetadataDestinations")}</p>}
          {consentPending && visibleLibrary.some(entry => !entry.track.localAudioId && entry.metadataPermission !== "manual") && <p id="metadata-help" class="description">{withLink("dashboardMetadataHelp", <a href="#welcome">{t("onboardingWelcome")}</a>)}</p>}
        </>} renderRow={entry => <TrackRow key={entry.track.id} track={entry.track} source={entry.source}>
          {playlistAction(entry.track, "artist")}
          <button class="text" type="button" onClick={() => setSimilar(entry.track)}>{t("dashboardSimilar")}</button>
          <div class="actions">
            <button class="tonal" onClick={() => play("library", entry.track.id)}>{t("dashboardPlay")}</button>
            <button class={entry.liked ? "selected icon-label motion-press" : "icon-label motion-press"} aria-pressed={entry.liked} onClick={() => update(entry.track.id, { liked: !entry.liked, disliked: false })}><MotionIcon icon={Heart} filled={entry.liked} like identity={entry.track.id} />{t("dashboardLike")}</button>
            <button class={entry.disliked ? "selected" : ""} aria-pressed={entry.disliked} onClick={() => update(entry.track.id, { disliked: !entry.disliked, liked: false })}>{t("dashboardDislike")}</button>
            {!entry.track.localAudioId && (hasRestrictedSpotifyMetadata(entry)
              ? entry.shared && <button type="button" onClick={() => update(entry.track.id, { shared: false })}>{t("dashboardTurnOffSharing")}</button>
              : <button class={entry.shared ? "selected" : ""} aria-pressed={entry.shared} onClick={() => update(entry.track.id, { shared: !entry.shared })}>{entry.shared ? t("dashboardShared") : t("dashboardShare")}</button>)}
            {!entry.track.localAudioId && <button aria-describedby={consentPending && entry.metadataPermission !== "manual" ? "metadata-destinations metadata-help" : "metadata-destinations"} disabled={pending > 0 || (consentPending && entry.metadataPermission !== "manual")} onClick={() => void enrich(entry.track.id)}>{enriching === entry.track.id ? t("dashboardEnriching") : t("dashboardEnrich")}</button>}
            <button class="danger text" onClick={() => deletion.remove(`library:${entry.track.id}`, entry.track.title, () => send({ type: "library-remove", trackId: entry.track.id }, t("dashboardDeletedTrack")))}>{t("dashboardDelete")}</button>
          </div>
          {!entry.track.localAudioId && <label class="friend-visibility toggle-row"><input type="checkbox" role="switch" checked={entry.friendHidden === true} onChange={event => update(entry.track.id, { friendHidden: event.currentTarget.checked })} />{t("dashboardHideFromFriends")}</label>}
          <label class="tag-editor"><span>{t("dashboardTags")}</span><input key={entry.track.tags.join(",")} defaultValue={entry.track.tags.join(", ")} aria-label={t("dashboardTrackTags").replace("$1", () => entry.track.title)} onBlur={event => updateTags(entry, event.currentTarget.value)} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} /></label>
          {!isAiSongTrack(entry.track) && !(consentPending && entry.metadataPermission !== "manual") && <TrackCreditsDetails store={creditsStore} trackId={entry.track.id} />}
        </TrackRow>} />
      </>}

      {tab === "dashboardRecommendations" && <>
        <div class="section-toolbar"><span><Odometer value={data.recommendations.length} {...countAffixes("dashboardTrackCount")} /></span>{!recommendationEmptyReason && <button class="filled motion-press" onClick={() => play("mix")}>{t("dashboardRecommendedMix")}</button>}</div>
        <div class="track-list">{(globalEnabled ? data.recommendations : []).map(item => <TrackRow key={item.track.id} track={item.track}>
          {playlistAction(item.track, "artist")}
          <p class="reasons">{item.reasons.length ? item.reasons.map(formatRecommendationReason).join(t("dashboardReasonSeparator")) : t("dashboardRecommendationReason")}<span class="score">{t("dashboardScore").replace("$1", String(Math.round(item.score * 100)))}</span></p>
          <div class="actions"><button onClick={() => play("recommendations", item.track.id)}>{t("dashboardPlay")}</button><button class="icon-label" onClick={() => addTrack(item.track, true)}><MotionIcon icon={Heart} filled={data.library.some(entry => entry.track.id === item.track.id && entry.liked)} like identity={item.track.id} />{t("dashboardLike")}</button><button onClick={() => addTrack(item.track)}>{t("dashboardAddToLibrary")}</button></div>
        </TrackRow>)}</div>
        {recommendationEmptyReason && <RecommendationEmpty reason={recommendationEmptyReason} pending={pending > 0} connection={globalConnection} retryConnection={retryGlobalConnection}
          openPrivacy={openPrivacy} openLibrary={() => openPage("dashboardLibrary")} openLibraryAdd={openLibraryAdd}
          playMix={mixAvailable ? () => play("mix") : undefined}
          playSavedSong={savedSong ? () => play("library", savedSong.track.id) : undefined} />}
      </>}

      {tab === "dashboardPeers" && <>
        <p class="description">{t("dashboardPeerDescription")}</p>
        <div class="peer-list">{peerSimilarities(data.library, peers).sort((a, b) => b.sim - a.sim).map(({ peer, sim }) => <article class="panel peer-row" key={peer.id}><div class="peer-avatar" aria-hidden="true"><Icon icon={Music} /></div><div class="peer-details"><h2>{t("dashboardAnonymousPeer").replace("$1", peer.id.slice(0, 8))}</h2><p>{data.onlinePeerIds.includes(peer.id) ? peer.nearby ? t("dashboardNearbyOnline") : t("dashboardOnline") : t("dashboardOffline")}{t("dashboardReasonSeparator")}<Odometer value={peer.tracks.length} {...countAffixes("dashboardSharedCount")} /></p><p>{t("dashboardPeerLastSeen").replace("$1", new Date(peer.lastSeen).toLocaleString(localizedLanguage()))}</p></div><div class="similarity"><strong>{Math.round(Math.min(1, sim) * 100)}%</strong><span>{t("dashboardSimilarity")}</span></div></article>)}</div>
        {!peers.length && !showGlobalConnection && <Empty>{t(globalEnabled ? "globalPeersEmpty" : "recsGlobalOff")}</Empty>}
      </>}

      {tab === "dashboardFriends" && <ListenPanel friends={data.friendState?.friends ?? []} pending={pending > 0 || consentPending} send={friendSend} />}
      {tab === "dashboardFriends" && <FriendsPanel state={data.friendState ?? emptyFriendState()} status={data.friendStatus} pending={pending > 0 || consentPending} consentPending={consentPending} send={friendSend} addTrack={addTrack} renderTrack={(track, children) => <TrackRow track={track}>{children}{playlistAction(track, "track")}</TrackRow>} />}
      {tab === "dashboardMixes" && <MixesPanel mixes={visibleMixes} deleteMix={mix => deletion.remove(`mix:${mix.id}`, mix.name, () => send({ type: "mix-delete", id: mix.id }, t("dashboardDeletedMix")))} tracks={data.mixTracks ?? {}} friends={data.friendState ?? emptyFriendState()} selfName={displayNameOrDefault(data.settings.displayName)} pending={pending > 0 || consentPending} consentPending={consentPending} send={send} playlistAction={playlistAction} />}
      {tab === "dashboardPlaylists" && <PlaylistsPanel playlists={data.playlists} smartPlaylists={data.smartPlaylistsV1} readErrors={data.playlistReadErrors} library={visibleLibrary} pending={pending > 0} send={send}
        following={following} presetRadioAvailable={presetRadioAvailable} openLibrary={() => openPage("dashboardLibrary")}
        textPlaylist={{ data, onSettings: () => openSettings("ai") }} />}
      {tab === "dashboardSummary" && <ListeningSummaryPanel library={visibleLibrary} enabled={data.settings.listeningLogEnabled !== false}
        pending={pending > 0} send={send} onSettings={() => openSettings("privacy")} />}
      {tab === "dashboardCompose" && <AiSongsPanel data={data} globalAiSongs={globalAiSongs} onSettings={() => openSettings("ai")} playlistAction={playlistAction} />}
      {tab === "dashboardTasteMap" && <TasteMap library={data.library} peers={peers} />}
      {tab === "dashboardSettings" && <SettingsForm selected={settingsTab} onSelect={openSettings} consent={data.consent} aiConsent={data.aiConsent} settings={data.settings} did={data.did} overlayFocus={overlayFocus} aiStatus={data.aiStatus} connected={Boolean(data.spotifyAuth)} spotifyDisplayName={data.spotifyAuth?.displayName} pending={pending > 0} send={send} onAiSettingsSaved={onAiSettingsSaved} onAiOriginCopied={onAiOriginCopied} />}
    </main>
    <PlayerBar onSettings={() => openSettings("general")} onSimilar={setSimilar} onNowPlaying={() => openPage("dashboardNowPlaying")} onState={setPlayerState} onNotice={showNotice} hidden={tab === "dashboardNowPlaying"} />
    {similar && <SimilarTracks reference={similar} library={visibleLibrary} recommendations={data.recommendations}
      pending={pending > 0} send={send} onClose={() => setSimilar(undefined)} />}
  </div>;
}

function parseTags(value: string) { return normalizeTags(value.split(/[,\u3001\n]/)); }

function TrackRow({ track, source, children }: { track: Track; source?: string; children: preact.ComponentChildren }) {
  const artwork = sanitizeArtwork(track.artwork);
  return <article class="panel track-row state-layer"><div class="artwork">{artwork ? <img src={artwork} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} /> : <Icon icon={Music} className="artwork-icon" />}</div><div class="track-content"><h2 title={track.title}>{track.title}</h2><p class="artist">{playerTrackArtist(track)}</p>{track.localAudioId && <p class="track-source">{t("dashboardAiTrack")}</p>}{source && <p class="track-source">{t("dashboardPlaybackSource").replace("$1", () => source)}</p>}{children}</div></article>;
}

function Empty({ children }: { children: preact.ComponentChildren }) { return <p class="empty panel">{children}</p>; }

function SettingsTabPanel({ id, selected, children }: { id: SettingsTab; selected: SettingsTab; children: preact.ComponentChildren }) {
  return <div id={`settings-panel-${id}`} class="settings-tabpanel" role="tabpanel" aria-labelledby={`settings-tab-${id}`} tabIndex={0} hidden={selected !== id}>{children}</div>;
}

function SettingsForm({ selected, onSelect, consent, aiConsent, settings, did, overlayFocus, aiStatus, connected, spotifyDisplayName, pending, send, onAiSettingsSaved, onAiOriginCopied }: { selected: SettingsTab; onSelect: (tab: SettingsTab) => void; consent?: LocalData["consent"]; aiConsent?: LocalData["aiConsent"]; settings: Settings; did?: string; overlayFocus?: OverlayFocus; aiStatus: LocalData["aiStatus"]; connected: boolean; spotifyDisplayName?: string; pending: boolean; send: (message: Command, success?: string) => Promise<boolean>; onAiSettingsSaved: () => void; onAiOriginCopied: () => void }) {
  const [draft, setDraft] = useState(settings);
  const [siteInput, setSiteInput] = useState("");
  const handledOverlayFocus = useRef<OverlayFocus>();
  useEffect(() => {
    const target = document.getElementById(`settings-tab-${selected}`);
    const tablist = target?.parentElement;
    if (!target || !tablist) return;
    const tabBounds = target.getBoundingClientRect();
    const listBounds = tablist.getBoundingClientRect();
    tablist.scrollLeft += Math.min(0, tabBounds.left - listBounds.left) + Math.max(0, tabBounds.right - listBounds.right);
  }, [selected]);
  useEffect(() => setDraft(previous => ({ ...previous, displayName: settings.displayName })), [settings.displayName]);
  useEffect(() => setDraft(previous => ({ ...previous, shareByDefault: settings.shareByDefault, autoImport: settings.autoImport, overlayEnabled: settings.overlayEnabled, showDeveloperInfo: settings.showDeveloperInfo, listeningLogEnabled: settings.listeningLogEnabled })), [settings.shareByDefault, settings.autoImport, settings.overlayEnabled, settings.showDeveloperInfo, settings.listeningLogEnabled]);
  useEffect(() => setDraft(previous => ({ ...previous, playbackTarget: settings.playbackTarget })), [settings.playbackTarget]);
  const hiddenSites = settings.overlayHiddenSites;
  const siteToHide = normalizeOverlaySite(siteInput.trim());
  const focusHost = overlayFocus?.host;
  const focusGlobal = overlayFocus !== undefined && focusHost === undefined;
  const focusSite = focusHost !== undefined && hiddenSites.includes(focusHost);
  const sharingDisabled = consent?.global !== "share";
  const hidingHelp = pending ? t("dashboardWait") : siteToHide && hiddenSites.includes(siteToHide) ? t("dashboardSiteAlreadyHidden") : siteInput && !siteToHide ? t("dashboardSiteInvalid") : t("dashboardSiteRequired");
  useEffect(() => {
    if (!overlayFocus || handledOverlayFocus.current === overlayFocus || selected !== "general") return;
    const target = document.querySelector(".settings-layout .overlay-highlight");
    if (target) handledOverlayFocus.current = overlayFocus;
    target?.scrollIntoView?.({ block: "center", behavior: "instant" });
    target?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
  }, [overlayFocus, focusSite, selected]);
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  const setQuickSetting = async (key: "shareByDefault" | "autoImport" | "overlayEnabled" | "showDeveloperInfo" | "listeningLogEnabled", value: boolean) => {
    if (await send({ type: "settings-update", settings: { [key]: value } })) set(key, value);
  };
  const save = () => {
    return send({ type: "settings-update", settings: { displayName: draft.displayName } });
  };
  return <div class="settings-layout">
    {!consent && <div id="settings-consent" tabIndex={-1}><ConsentPanel pending={pending} send={send} /></div>}
    <div class="settings-tabs" role="tablist" aria-label={t("dashboardSettings")}><SlidingSelection selected={selected} selector='[aria-selected="true"]' />{settingsTabs.map((item, index) => <button type="button" key={item.id} id={`settings-tab-${item.id}`} role="tab" aria-selected={selected === item.id} aria-controls={`settings-panel-${item.id}`} tabIndex={selected === item.id ? 0 : -1} onClick={() => onSelect(item.id)} onKeyDown={event => {
      let next: number;
      switch (event.key) {
        case "ArrowRight": next = (index + 1) % settingsTabs.length; break;
        case "ArrowLeft": next = (index + settingsTabs.length - 1) % settingsTabs.length; break;
        case "Home": next = 0; break;
        case "End": next = settingsTabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      onSelect(settingsTabs[next].id);
      const target = document.getElementById(`settings-tab-${settingsTabs[next].id}`);
      target?.focus({ preventScroll: true });
    }}>{t(item.message)}</button>)}</div>
    <SettingsTabPanel id="general" selected={selected}>
      <form class="panel settings-panel" onSubmit={event => { event.preventDefault(); void save(); }}>
        <h2>{t("dashboardBasicSettings")}</h2>
        <label>{t("dashboardDisplayName")}<input maxLength={40} placeholder={t("defaultListenerName")} value={draft.displayName} onInput={event => set("displayName", event.currentTarget.value)} /></label>
        <label class="toggle-row"><input type="checkbox" role="switch" checked={draft.shareByDefault} disabled={pending || sharingDisabled} aria-describedby={sharingDisabled ? "default-sharing-help" : undefined} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = draft.shareByDefault; void setQuickSetting("shareByDefault", value); }} />{t("dashboardShareNewTracks")}</label>
        {sharingDisabled && <p id="default-sharing-help" class="description">{withLink("dashboardDefaultSharingHelp", <a href="#settings/privacy">{t("dashboardSharingPrivacy")}</a>)}</p>}
        <label id="overlay-enabled" class={`toggle-row overlay-setting${focusGlobal ? " overlay-highlight" : ""}`}>
          <input type="checkbox" role="switch" checked={draft.overlayEnabled} disabled={pending} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = draft.overlayEnabled; void setQuickSetting("overlayEnabled", value); }} />
          {t("dashboardShowMiniPlayer")}
        </label>
        <label>{t("dashboardPlaybackMethod")}<select value={draft.playbackTarget} disabled={pending} onChange={event => {
          const playbackTarget = event.currentTarget.value === "panel" ? "panel" : "tab";
          event.currentTarget.value = draft.playbackTarget;
          void send({ type: "settings-update", settings: { playbackTarget } }).then(saved => { if (saved) set("playbackTarget", playbackTarget); });
        }}>
          <option value="tab">{t("dashboardPlaybackTab")}</option>
          <option value="panel">{t("dashboardPlaybackPanel")}</option>
        </select></label>
        <p class="description">{t("dashboardPlaybackPrivacy")}</p>
        <p class="description">{t("dashboardSaveSettingsHelp")}</p>
        <button class="filled" disabled={pending}>{t("dashboardSaveDisplayName")}</button>
      </form>
      <section class="panel settings-panel" aria-labelledby="overlay-hidden-sites-heading">
        <h2 id="overlay-hidden-sites-heading">{t("dashboardHiddenSites")}</h2>
        <form onSubmit={event => {
          event.preventDefault();
          if (!siteToHide || pending) return;
          void send({ type: "overlay-hide", scope: "site", host: siteToHide }, t("dashboardSiteHidden")).then(saved => { if (saved) setSiteInput(""); });
        }}>
          <label>{t("dashboardSiteName")}<input value={siteInput} onInput={event => setSiteInput(event.currentTarget.value)} placeholder="example.com" autoComplete="off" spellcheck={false} aria-describedby="overlay-site-input-help" /></label>
          <p id="overlay-site-input-help" class="description">{hidingHelp}</p>
          <button class="filled" disabled={pending || !siteToHide || hiddenSites.includes(siteToHide)} aria-describedby="overlay-site-input-help">{t("dashboardHideOnSite")}</button>
        </form>
        {hiddenSites.length ? <ul class="overlay-hidden-sites">{hiddenSites.map((host, index) => {
          const nameId = `overlay-hidden-site-name-${index}`;
          return <li key={host} class={focusHost === host ? "overlay-highlight" : ""}>
            <span id={nameId}>{host}</span>
            <button disabled={pending} aria-describedby={nameId}
              onClick={() => void send({ type: "overlay-unhide", scope: "site", host }, t("dashboardSiteUnhidden"))}>
              {t("dashboardShowAgain")}
            </button>
          </li>;
        })}</ul> : <p class="description">{t("dashboardNoHiddenSites")}</p>}
      </section>
    </SettingsTabPanel>
    <SettingsTabPanel id="appearance" selected={selected}><AppearanceSettings settings={settings} pending={pending} send={send} /></SettingsTabPanel>
    <SettingsTabPanel id="privacy" selected={selected}>
      {consent ? <ConsentPanel consent={consent} pending={pending} send={send} /> : <section class="panel settings-panel"><h2>{t("dashboardSharingPrivacy")}</h2><p class="description">{t("dashboardChooseAbove")}</p><button type="button" onClick={() => { const target = document.getElementById("settings-consent"); target?.focus(); target?.scrollIntoView?.({ block: "start" }); }}>{t("dashboardChoosePreferences")}</button></section>}
      <section class="panel settings-panel" aria-labelledby="listening-log-heading">
        <h2 id="listening-log-heading">{t("dashboardListeningLog")}</h2>
        <label class="toggle-row"><input id="listening-log-enabled" type="checkbox" role="switch" checked={draft.listeningLogEnabled !== false} disabled={pending} aria-describedby="listening-log-description" onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = draft.listeningLogEnabled !== false; void setQuickSetting("listeningLogEnabled", value); }} />{t("dashboardListeningLogToggle")}</label>
        <p id="listening-log-description" class="description">{t("dashboardListeningLogDescription")}</p>
      </section>
    </SettingsTabPanel>
    <SettingsTabPanel id="integrations" selected={selected}>
      {isSpotifyEnabled() && <SpotifySettings clientId={settings.spotifyClientId} connected={connected} displayName={spotifyDisplayName} pending={pending} consentPending={!consent} consentSettingsHref="#settings/privacy" send={send} />}
      <LyricsSettings />
      <LyricsTranslationSettings data={{ settings, consent, aiConsent }} pending={pending} send={send} onAiSettings={() => onSelect("ai")} />
    </SettingsTabPanel>
    <SettingsTabPanel id="ai" selected={selected}>
      <AiSettingsPanel consentPending={!consent} aiConsent={aiConsent} settings={settings.ai} localSettings={settings.aiLocal} taggingEnabled={settings.aiTaggingEnabled} status={aiStatus} pending={pending} send={send} onSaved={onAiSettingsSaved} onCopied={onAiOriginCopied} />
    </SettingsTabPanel>
    <SettingsTabPanel id="backup" selected={selected}>
      {!consent && <p class="description" id="vault-access-help">{withLink("dashboardVaultAccessHelp", <a href="#settings/privacy">{t("dashboardChoosePreferencesLink")}</a>)}</p>}
      <fieldset class="vault-access" disabled={!consent} aria-describedby={!consent ? "vault-access-help" : undefined}><VaultSettingsPanel active={selected === "backup"} /></fieldset>
    </SettingsTabPanel>
    <SettingsTabPanel id="advanced" selected={selected}>
      <section class="panel settings-panel"><h2>{t("dashboardDeveloperSettings")}</h2>
        <p class="description">DID {did ? `${did.slice(0, 18)}…${did.slice(-8)}` : t("dashboardDidUnavailable")}</p>
        {!did && <p class="description">{t("dashboardDidBrowser")}</p>}
        <label class="toggle-row"><input id="show-developer-info" type="checkbox" role="switch" checked={draft.showDeveloperInfo === true} disabled={pending} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = draft.showDeveloperInfo === true; void setQuickSetting("showDeveloperInfo", value); }} />{t("dashboardShowDeveloperInfo")}</label>
        <p class="description">{t("dashboardChangesSaved")}</p>
      </section>
      <NetworkDiagnosticsPanel showDeveloperInfo={draft.showDeveloperInfo === true} />
      <section class="panel settings-panel danger-zone"><h2>{t("dashboardClearData")}</h2><p class="description">{t("dashboardClearDataDescription")}</p><button class="danger" disabled={pending} onClick={async () => { if (await confirmDialog({ title: t("dashboardClearDataTitle"), description: t("dashboardClearDataConfirmDescription"), confirmLabel: t("dashboardClearAll"), danger: true })) void send({ type: "clear-data" }, t("dashboardDataCleared")); }}>{t("dashboardClearAllData")}</button></section>
      <AboutSection />
    </SettingsTabPanel>
  </div>;
}

function TasteMap({ library, peers }: { library: LibraryEntry[]; peers: PeerState[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const angle = useRef({ yaw: -0.45, pitch: 0.3 });
  const draw = useRef<() => void>(() => undefined);
  useEffect(() => {
    const surface = canvas.current!;
    const ctx = surface.getContext("2d");
    if (!ctx) return;
    const me = tasteProfile(library).position;
    const axes = [t("dashboardAxisEnergy"), t("dashboardAxisMood"), t("dashboardAxisSound")];
    draw.current = () => {
      const { width, height } = surface.getBoundingClientRect();
      const style = getComputedStyle(surface);
      const color = (name: string) => style.getPropertyValue(`--${name}`).trim();
      const dpr = window.devicePixelRatio || 1;
      surface.width = Math.round(width * dpr); surface.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
      const scale = Math.min(width, height) * 0.29;
      const project = (point: Vec3) => {
        const cy = Math.cos(angle.current.yaw), sy = Math.sin(angle.current.yaw);
        const cp = Math.cos(angle.current.pitch), sp = Math.sin(angle.current.pitch);
        const x = point[0] * cy + point[2] * sy;
        const z = -point[0] * sy + point[2] * cy;
        return { x: width / 2 + x * scale, y: height / 2 - (point[1] * cp - z * sp) * scale, depth: point[1] * sp + z * cp };
      };
      ctx.lineWidth = 1; ctx.font = `${style.fontSize} ${style.fontFamily}`;
      for (let axis = 0; axis < 3; axis++) {
        const start: Vec3 = [0, 0, 0], end: Vec3 = [0, 0, 0]; start[axis] = -1.25; end[axis] = 1.25;
        const a = project(start), b = project(end);
        ctx.strokeStyle = color("color-outline"); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.fillStyle = color("color-on-surface-variant"); ctx.fillText(axes[axis], Math.min(width - 80, Math.max(8, b.x + 9)), Math.max(18, b.y));
      }
      const points = [
        ...library.filter(entry => entry.liked).map(entry => ({ position: trackPosition(entry.track), color: "color-on-surface-variant", size: 3, label: "" })),
        ...peers.map(peer => ({ position: peer.profile.position, color: peer.nearby ? "color-success" : "color-chart-peer", size: peer.nearby ? 6 : 4, label: t("dashboardAnonymousPeer").replace("$1", peer.id.slice(0, 8)) })),
        { position: me, color: "color-primary", size: 9, label: t("dashboardYou") },
      ].map(point => ({ ...point, projected: project(point.position) })).sort((a, b) => a.projected.depth - b.projected.depth);
      for (const point of points) {
        ctx.fillStyle = color(point.color); ctx.beginPath(); ctx.arc(point.projected.x, point.projected.y, point.size, 0, Math.PI * 2); ctx.fill();
        if (point.label) {
          ctx.fillStyle = color("color-on-surface");
          ctx.fillText(point.label.slice(0, 24), point.projected.x + point.size + 5, point.projected.y + 4);
        }
      }
    };
    const resize = new ResizeObserver(() => draw.current()); resize.observe(surface); draw.current();
    const appearance = [matchMedia("(prefers-color-scheme: dark)"), matchMedia("(prefers-contrast: more)")];
    const redraw = () => draw.current();
    for (const query of appearance) query.addEventListener("change", redraw);
    return () => { resize.disconnect(); for (const query of appearance) query.removeEventListener("change", redraw); };
  }, [library, peers]);
  const pointer = useRef<{ x: number; y: number }>();
  return <section class="panel map-panel"><div class="section-toolbar"><p class="description">{t("dashboardRotateMap")}</p><button onClick={() => { angle.current = { yaw: -0.45, pitch: 0.3 }; draw.current(); }}>{t("dashboardResetMap")}</button></div><canvas ref={canvas} tabIndex={0} aria-label={t("dashboardMapLabel")} onPointerDown={event => { pointer.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => { if (!pointer.current) return; angle.current.yaw += (event.clientX - pointer.current.x) * 0.008; angle.current.pitch = Math.max(-1.4, Math.min(1.4, angle.current.pitch + (event.clientY - pointer.current.y) * 0.008)); pointer.current = { x: event.clientX, y: event.clientY }; draw.current(); }} onPointerUp={() => { pointer.current = undefined; }} onPointerCancel={() => { pointer.current = undefined; }} onKeyDown={event => { if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return; event.preventDefault(); angle.current.yaw += event.key === "ArrowLeft" ? -0.1 : event.key === "ArrowRight" ? 0.1 : 0; angle.current.pitch += event.key === "ArrowUp" ? -0.1 : event.key === "ArrowDown" ? 0.1 : 0; draw.current(); }} /><div class="legend"><span><i class="self" />{t("dashboardYou")}</span><span><i class="near" />{t("dashboardNearbyPeers")}</span><span><i class="peer" />{t("dashboardPeers")}</span><span><i class="track" />{t("dashboardLikedTracks")}</span></div></section>;
}

export async function mountDashboard(container: HTMLElement) {
  document.documentElement.lang = localizedLanguage();
  const theme = installTheme();
  await theme.ready;
  render(<App />, container);
  return () => {
    render(null, container);
    theme.dispose();
  };
}
