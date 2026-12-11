import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { GlobalConnectionNotice, useGlobalConnection } from "../shared/global-connection-notice";
import { Check, Heart, Pause, Play, Plus, SkipBack, SkipForward } from "lucide";
import { Icon } from "../shared/icons";
import { MotionIcon } from "../shared/motion-icon";
import { render } from "preact";
import { installTheme } from "../shared/theme-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { sanitizeArtwork } from "../core/protocol";
import type { PopupRequest, PopupStateResult } from "../shared/messages";
import { overlaySiteFromUrl } from "../shared/storage";
import { OverlayVisibility } from "./overlay-visibility";
import { Volume } from "./volume";
import { openPlaylistPicker } from "../shared/playlist-picker";
import { SNACKBAR_MS } from "../shared/snackbar";
import { playerTrackArtist } from "../shared/ai-songs";
import { BrandLogo } from "../shared/brand";
import { createArtworkLighting } from "../shared/artwork-lighting";
import { PlayerExtras } from "../shared/player-extras";
import { localPageArtwork } from "../shared/page-artwork";
import { createRadioEndedNotice } from "../shared/radio";
import { RadioStatus } from "../shared/radio-status";
import "./style.css";

type State = Extract<PopupStateResult, { ok: true }>;

function App() {
  const [data, setData] = useState<State>();
  const [tab, setTab] = useState<chrome.tabs.Tab>();
  const [status, setStatus] = useState("");
  const [completion, setCompletion] = useState<{ message: string }>();
  const [pending, setPending] = useState(false);
  const [starting, setStarting] = useState(false);
  const refresh = useRef<() => Promise<void>>(async () => undefined);
  const restoreFocus = useRef<HTMLElement>();
  const nowPlaying = useRef<HTMLElement>(null);
  const lighting = useRef<{ host: HTMLElement; update: ReturnType<typeof createArtworkLighting> }>();
  const host = overlaySiteFromUrl(tab?.url);

  useEffect(() => {
    if (!completion) return;
    const timer = setTimeout(() => setCompletion(undefined), SNACKBAR_MS);
    return () => clearTimeout(timer);
  }, [completion]);

  const radioEnded = useRef(createRadioEndedNotice());
  const ended = data?.state.radioEnded;
  useEffect(() => {
    void radioEnded.current(ended).then(show => { if (show) setCompletion({ message: t("radioEnded") }); });
  }, [ended?.at]);

  useEffect(() => {
    if (!pending && restoreFocus.current?.isConnected) {
      restoreFocus.current.focus();
      restoreFocus.current = undefined;
    }
  }, [pending]);

  useEffect(() => {
    let active = true;
    let port: chrome.runtime.Port | undefined;
    let currentTab: chrome.tabs.Tab | undefined;
    let latestLoad = 0;
    const load = async () => {
      const request = ++latestLoad;
      const reply: PopupStateResult | undefined = await chrome.runtime.sendMessage({ target: "background", type: "popup-state", tabId: currentTab?.id });
      if (!active || request !== latestLoad) return;
      if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "popupLoadFailed") : t("popupLoadFailed"));
      setData(reply);
    };
    refresh.current = load;
    const reload = () => { void load().catch(() => { if (active) setStatus(t("popupRefreshFailed")); }); };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && (changes.settings || changes.consent || changes.playlists || changes.network || changes.globalConnectingSince)) reload();
    };
    chrome.storage.onChanged.addListener(changed);
    void chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => {
      if (!active) return;
      currentTab = tabs[0];
      setTab(currentTab);
      port = chrome.runtime.connect({ name: "popup" });
      port.onMessage.addListener(reload);
      port.postMessage({ type: "popup-watch", tabId: currentTab?.id });
      return load();
    }).catch(() => { if (active) setStatus(t("popupReopenAfterLoadFailed")); });
    return () => { active = false; chrome.storage.onChanged.removeListener(changed); port?.disconnect(); };
  }, []);

  const send = async (request: PopupRequest, success = ""): Promise<boolean> => {
    if (request.type === "start-playback" && (starting || data?.state.preparing)) return false;
    if (document.activeElement instanceof HTMLElement) restoreFocus.current = document.activeElement;
    setPending(true);
    const startsTab = request.type === "start-playback" && data?.settings.playbackTarget === "tab" && !data.state.current?.track.localAudioId;
    if (startsTab) setStarting(true);
    setStatus("");
    setCompletion(undefined);
    try {
      const reply = await chrome.runtime.sendMessage(request);
      if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "popupNoReply") : t("popupNoReply"));
      await refresh.current();
      if (success) setCompletion({ message: success });
      return true;
    } catch (error) {
      setStatus(formatAppError(error, "popupActionFailed"));
      return false;
    } finally { if (startsTab) setStarting(false); setPending(false); }
  };
  const command = (cmd: "toggle" | "next" | "prev" | "like") => {
    if (cmd !== "like" && (starting || data?.state.preparing)) return;
    void send(cmd === "toggle" && !data?.state.playing && !data?.state.preview
      ? { target: "background", type: "start-playback", playbackTarget: data?.settings.playbackTarget, windowId: tab?.windowId }
      : { target: "background", type: "player-command", cmd });
  };
  const globalConnection = useGlobalConnection(data?.settings.consent, data?.state.network ?? "offline", data?.globalConnectingSince);
  const current = data?.state.current;
  const preview = data?.state.preview;
  const preparing = starting || data?.state.preparing === true;
  const page = !preparing && !data?.state.playing && !preview && data?.settings.consent?.autoImport ? data.page : undefined;
  const pagePlaying = page?.media?.available ? page.media.playing : page?.playing;
  const pageArtwork = localPageArtwork(page?.thumbnail);
  const artwork = sanitizeArtwork(current?.track.artwork);
  useLayoutEffect(() => {
    const host = nowPlaying.current;
    if (!host) { lighting.current?.update(undefined); lighting.current = undefined; return; }
    if (lighting.current?.host !== host) lighting.current = { host, update: createArtworkLighting(host) };
    lighting.current.update(preview ? undefined : artwork);
  }, [artwork, !!current, !!preview, !!page]);
  const [privacyBefore, privacyAfter] = t("popupEnableRecommendations").split("$1");
  const playbackUnavailable = data?.state.consentPending ? t("popupSetupToPlay")
    : data?.state.recommendationsEnabled === false ? <>{privacyBefore}<a href="dashboard.html#settings/privacy" onClick={event => { event.preventDefault(); void send({ target: "background", type: "open-dashboard", settings: "privacy" }); }}>{t("popupPrivacy")}</a>{privacyAfter}</> : "";
  return <main>
    <h1><BrandLogo /></h1>
    {data ? <>
      <GlobalConnectionNotice state={globalConnection} pending={pending}
        onRetry={() => void send({ target: "background", type: "global-rejoin" })} />
      {data.state.consentPending && <div class="setup-notice"><p class="hint">{t("popupSetupPrompt")}</p><button disabled={pending} onClick={() => void send({ target: "background", type: "open-dashboard", welcome: true })}>{t("popupGettingStarted")}</button></div>}
      {preview ? <section key="preview" aria-label={t("popupPreviewLabel")}>
        <p class="title">{preview.title}</p><p class="hint">{t("popupPreviewHint")}</p>
        <button class="filled playback-button playback-button--primary" aria-label={preview.playing ? t("popupPause") : t("popupPlay")} aria-pressed={preview.playing} title={preview.playing ? t("popupPause") : t("popupPlay")} aria-describedby={preview.loading ? "preview-loading" : undefined} disabled={pending || preview.loading} onClick={() => command("toggle")}><MotionIcon icon={preview.playing ? Pause : Play} /></button>
        {preview.loading && <p id="preview-loading" role="status" class="hint motion-tide">{t("popupPreviewLoading")}</p>}
      </section> : page ? <section key="page" class="now-playing glass" aria-label={t("popupNowPlaying")}>
        <div class="track">
          <div class="art">{pageArtwork && <img key={pageArtwork} src={pageArtwork} alt="" onError={event => { event.currentTarget.hidden = true; }} />}</div>
          <div class="metadata"><p class="title">{page.title}</p><p class="artist">{page.artist}</p></div>
        </div>
        <p class="hint page-source">{t(page.remote
          ? (pagePlaying ? "popupPlayingInOtherTab" : "popupPausedInOtherTab")
          : (pagePlaying ? "popupPlayingOnSite" : "popupPausedOnSite")).replace("$1", () => page.site)}</p>
        <div class="controls">
          <button class="filled playback-button playback-button--primary" disabled={pending || !page.media?.available} aria-label={pagePlaying ? t("popupPause") : t("popupPlay")} aria-pressed={!!pagePlaying} title={pagePlaying ? t("popupPause") : t("popupPlay")} onClick={() => void send({ target: "background", type: "popup-page-command", tabId: tab?.id, pageTarget: page.pageTarget, cmd: pagePlaying ? "pause" : "play" })}><MotionIcon icon={pagePlaying ? Pause : Play} /></button>
          <button disabled={pending} aria-pressed={page.liked} aria-label={page.liked ? t("popupUnlike") : t("popupLike")} onClick={() => void send({ target: "background", type: "popup-add-page", tabId: tab?.id, pageTarget: page.pageTarget, liked: !page.liked })}><MotionIcon icon={Heart} filled={page.liked} like identity={page.pageTarget} /></button>
        </div>
        <div class="page-actions motion-controls">
          <button class="wide tonal icon-label motion-press" disabled={pending || page.inLibrary} onClick={() => void send({ target: "background", type: "popup-add-page", tabId: tab?.id, pageTarget: page.pageTarget }, t("popupAddedToLibrary"))}><Icon icon={page.inLibrary ? Check : Plus} />{page.inLibrary ? t("popupAlreadyAdded") : t("popupAddTrack")}</button>
          <button class="wide tonal icon-label motion-press" disabled={pending} onClick={() => { void openPlaylistPicker(document.body, { page: true, trackId: page.trackId, pageTarget: page.pageTarget, tabId: tab?.id }, { notify: (message, completed) => {
            if (completed) setCompletion({ message });
            else setStatus(message);
          } }); }}><Icon icon={Plus} />{t("popupAddToPlaylist")}</button>
          <button class="wide text" disabled={pending} onClick={() => void send({ target: "background", type: "popup-page-command", tabId: tab?.id, pageTarget: page.pageTarget, cmd: "focus" })}>{t("popupOpenSourceTab")}</button>
        </div>
      </section> : current ? <section key="current" ref={nowPlaying} class="now-playing glass" aria-label={t("popupNowPlaying")}>
        <div class="track">
          <div class="art">{artwork && <img key={artwork} src={artwork} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; lighting.current?.update(undefined); }} />}</div>
          <div class="metadata"><p class="title">{current.track.title}</p><p class={current.track.localAudioId ? "hint" : "artist"}>{playerTrackArtist(current.track)}</p></div>
        </div>
        {data.state.radio ? <RadioStatus radio={data.state.radio} pending={pending} stop={() => void send({ target: "background", type: "radio-stop" }, t("radioStopped"))} />
          : data.state.playlistSource && data.state.sourceName && <p class="playlist-source">{data.state.sourceName}</p>}
        <div class="controls">
          <button class="tonal playback-button" disabled={pending || preparing} aria-label={t("popupPrevious")} onClick={() => command("prev")}><Icon icon={SkipBack} /></button>
          <button class="filled playback-button playback-button--primary" disabled={pending || preparing} aria-describedby={preparing ? "youtube-preparing" : undefined} aria-label={data.state.playing ? t("popupPause") : t("popupPlay")} aria-pressed={data.state.playing} title={data.state.playing ? t("popupPause") : t("popupPlay")} onClick={() => command("toggle")}><MotionIcon icon={data.state.playing ? Pause : Play} /></button>
          <button class="tonal playback-button" disabled={pending || preparing} aria-label={t("popupNext")} onClick={() => command("next")}><Icon icon={SkipForward} /></button>
          <button disabled={pending} aria-pressed={current.liked} aria-label={t("popupLike")} onClick={() => command("like")}><MotionIcon icon={Heart} filled={current.liked} like identity={current.track.id} /></button>
        </div>
        <button class="wide tonal icon-label motion-press" disabled={pending} onClick={() => { void openPlaylistPicker(document.body, [current.track], { notify: (message, completed) => {
          if (completed) setCompletion({ message });
          else setStatus(message);
        } }); }}><Icon icon={Plus} />{t("popupAddToPlaylist")}</button>
      </section> : <><button class="wide filled" aria-describedby={preparing ? "youtube-preparing" : playbackUnavailable ? "playback-unavailable" : undefined} disabled={pending || preparing || data.state.consentPending || data.state.recommendationsEnabled === false} onClick={() => { void send({ target: "background", type: "start-playback", playbackTarget: data?.settings.playbackTarget, windowId: tab?.windowId }); }}>{t("popupPlayMix")}</button>{playbackUnavailable && <p class="hint" id="playback-unavailable">{playbackUnavailable}</p>}</>}
      {page && <section class="extension-resume" aria-label={t("popupPlayerControls")}>
        <p class="hint">{t("popupPlayer")}</p>
        {current && <p class="title">{current.track.title}</p>}
        <button class="wide filled icon-label motion-press" disabled={pending || (!current && (data.state.consentPending || data.state.recommendationsEnabled === false))} aria-describedby={!current && playbackUnavailable ? "playback-unavailable" : undefined} onClick={() => command("toggle")}>{current ? <><Icon icon={Play} />{t("popupPlayInJukebox")}</> : t("popupPlayMix")}</button>
        {!current && playbackUnavailable && <p class="hint" id="playback-unavailable">{playbackUnavailable}</p>}
      </section>}
      {preparing && <p id="youtube-preparing" role="status" class="hint motion-tide">{t("popupPreparingYouTube")}</p>}
      <Volume volume={data.state.volume} muted={data.state.muted} send={async (cmd, value) => {
        let delivered = false;
        try {
          const reply = await chrome.runtime.sendMessage({ target: "background", type: "player-command", cmd, ...(value === undefined ? {} : { value }) });
          if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "popupNoReply") : t("popupNoReply"));
          delivered = true;
          await refresh.current();
        } catch (error) { setStatus(formatAppError(error, "popupVolumeFailed")); }
        return delivered;
      }} />
      <PlayerExtras state={data.state} command={(cmd, value) => { void send({ target: "background", type: "player-command", cmd: cmd as Exclude<typeof cmd, "seek" | "select">, value }); }} sleep={value => { void send({ target: "background", type: "sleep-timer", value }); }} />
      {!preview && <section aria-labelledby="playlists-heading">
        <h2 id="playlists-heading">{t("popupPlaylists")}</h2>
        {data.playlists.length ? <div class="playlist-list">
          {data.playlists.map(({ id, name, trackCount }) => <button key={id} class="wide tonal motion-press playlist-row" disabled={pending || preparing || data.state.consentPending || trackCount === 0} onClick={() => void send({ target: "background", type: "play", source: `playlist:${id}`, playbackTarget: data.settings.playbackTarget, windowId: tab?.windowId }, t("popupPlaylistStarted"))}><span>{name}</span><span class="playlist-count">{t(trackCount === 1 ? "popupTrackCountOne" : "popupTrackCount").replace("$1", String(trackCount))}</span></button>)}
        </div> : <p class="hint">{t("popupNoPlaylists")}</p>}
      </section>}
      {!preparing && data.state.listenBlocked && <button class="wide filled" disabled={pending} aria-describedby="listen-blocked" onClick={() => command("toggle")}>{t("listenTapToJoin")}</button>}
      {!preparing && data.state.needsGesture && <p id={data.state.listenBlocked ? "listen-blocked" : undefined} class="hint">{data.state.listenBlocked ? t("listenBlocked") : data.state.output === "local" ? t("popupPressPlay") : data.state.output === "embed" ? t("popupPressPlayInPanel") : t("popupPressPlayInTab")}</p>}
      <div class="destinations">
        {data.state.playerTabOpen && <button class="player-tab text" disabled={pending} onClick={() => { void send({ target: "background", type: "open-player-tab" }); }}>{t("popupOpenPlayerTab")}</button>}
        <button disabled={pending} onClick={() => { void send({ target: "background", type: "open-dashboard" }); }}>{t("popupOpenDashboard")}</button>
      </div>
      <OverlayVisibility enabled={data.settings.overlayEnabled} tabHidden={data.tabHidden} hiddenSites={data.settings.overlayHiddenSites} tabId={tab?.id} host={host} pending={pending} send={send} />
    </> : <p role="status">{t("popupLoading")}</p>}
    <p role="status" aria-live="polite" class="status">{status || (pending ? t("popupWorking") : "")}</p>
    <div role="status" aria-live="polite" class="completion-snackbar snackbar">{completion && <span class="snackbar-message">{completion.message}</span>}</div>
  </main>;
}

document.documentElement.lang = localizedLanguage();
void installTheme().ready.then(() => render(<App />, document.getElementById("app")!));

