import { render } from "preact";
import { installTheme } from "../shared/theme-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { sanitizeArtwork } from "../core/protocol";
import type { PopupRequest, PopupStateResult } from "../shared/messages";
import { overlaySiteFromUrl } from "../shared/storage";
import { QuickSettings } from "./settings";
import { SpotifySettings } from "../shared/spotify-settings";
import { Volume } from "./volume";
import { openPlaylistPicker } from "../shared/playlist-picker";
import { SNACKBAR_MS } from "../shared/snackbar";
import { playerTrackArtist } from "../shared/ai-songs";
import { BrandLogo } from "../shared/brand";
import { createArtworkLighting } from "../shared/artwork-lighting";
import { PlayerExtras } from "../shared/player-extras";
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
      if (!reply?.ok) throw new Error(reply && !reply.ok ? reply.error : "データを読み込めませんでした。");
      setData(reply);
    };
    refresh.current = load;
    const reload = () => { void load().catch(() => { if (active) setStatus("データを更新できませんでした。ポップアップを開き直してください。"); }); };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && (changes.settings || changes.consent || changes.spotifyAuth)) reload();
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
    }).catch(() => { if (active) setStatus("データを読み込めませんでした。ポップアップを開き直してください。"); });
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
      if (!reply?.ok) throw new Error(reply?.error ?? "応答がありませんでした。");
      await refresh.current();
      if (success) setCompletion({ message: success });
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "操作に失敗しました。");
      return false;
    } finally { if (startsTab) setStarting(false); setPending(false); }
  };
  const command = (cmd: "toggle" | "next" | "prev" | "like") => {
    if (cmd !== "like" && (starting || data?.state.preparing)) return;
    void send(cmd === "toggle" && !data?.state.playing && !data?.state.preview
      ? { target: "background", type: "start-playback", playbackTarget: data?.settings.playbackTarget, windowId: tab?.windowId }
      : { target: "background", type: "player-command", cmd });
  };
  const current = data?.state.current;
  const preview = data?.state.preview;
  const preparing = starting || data?.state.preparing === true;
  const artwork = sanitizeArtwork(current?.track.artwork);
  useLayoutEffect(() => {
    const host = nowPlaying.current;
    if (!host) { lighting.current?.update(undefined); lighting.current = undefined; return; }
    if (lighting.current?.host !== host) lighting.current = { host, update: createArtworkLighting(host) };
    lighting.current.update(preview ? undefined : artwork);
  }, [artwork, !!current, !!preview]);
  const playbackUnavailable = data?.state.consentPending ? "はじめにでネットワーク機能を設定すると再生できます。"
    : data?.state.recommendationsEnabled === false ? <>ダッシュボードの<a href="dashboard.html#settings/privacy" onClick={event => { event.preventDefault(); void send({ target: "background", type: "open-dashboard", settings: "privacy" }); }}>プライバシー</a>で GLOBAL のおすすめを有効にすると再生できます。</> : "";
  return <main>
    <h1><BrandLogo /></h1>
    {data ? <>
      {data.state.consentPending && <div class="setup-notice"><p class="hint">ネットワーク機能を使う前に利用方法を選んでください。</p><button disabled={pending} onClick={() => void send({ target: "background", type: "open-dashboard", welcome: true })}>はじめに</button></div>}
      {preview ? <section key="preview" aria-label="近くの人の AI 曲の試聴">
        <p class="title">{preview.title}</p><p class="hint">近くの人の AI 曲 (試聴)</p>
        <button class="filled playback-button playback-button--primary" aria-label={preview.playing ? "一時停止" : "再生"} aria-pressed={preview.playing} title={preview.playing ? "一時停止" : "再生"} aria-describedby={preview.loading ? "preview-loading" : undefined} disabled={pending || preview.loading} onClick={() => command("toggle")}>{preview.playing ? "Ⅱ" : "▶"}</button>
        {preview.loading && <p id="preview-loading" role="status" class="hint">試聴の音声を取得しています…</p>}
      </section> : current ? <section key="current" ref={nowPlaying} class="now-playing glass" aria-label="再生中の曲">
        <div class="track">
          <div class="art">{artwork && <img key={artwork} src={artwork} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; lighting.current?.update(undefined); }} />}</div>
          <div class="metadata"><p class="title">{current.track.title}</p><p class={current.track.localAudioId ? "hint" : "artist"}>{playerTrackArtist(current.track)}</p></div>
        </div>
        {data.state.playlistSource && data.state.sourceName && <p class="playlist-source">{data.state.sourceName}</p>}
        <div class="controls">
          <button class="tonal playback-button" disabled={pending || preparing} aria-label="前へ" onClick={() => command("prev")}>⏮</button>
          <button class="filled playback-button playback-button--primary" disabled={pending || preparing} aria-describedby={preparing ? "youtube-preparing" : undefined} aria-label={data.state.playing ? "一時停止" : "再生"} aria-pressed={data.state.playing} title={data.state.playing ? "一時停止" : "再生"} onClick={() => command("toggle")}>{data.state.playing ? "Ⅱ" : "▶"}</button>
          <button class="tonal playback-button" disabled={pending || preparing} aria-label="次へ" onClick={() => command("next")}>⏭</button>
          <button disabled={pending} aria-pressed={current.liked} aria-label="いいね" onClick={() => command("like")}>{current.liked ? "♥" : "♡"}</button>
        </div>
        <button class="wide tonal" disabled={pending} onClick={() => { void openPlaylistPicker(document.body, [current.track], { notify: (message, completed) => {
          if (completed) setCompletion({ message });
          else setStatus(message);
        } }); }}>＋ プレイリストに追加</button>
      </section> : <><button class="wide filled" aria-describedby={preparing ? "youtube-preparing" : playbackUnavailable ? "playback-unavailable" : undefined} disabled={pending || preparing || data.state.consentPending || data.state.recommendationsEnabled === false} onClick={() => { void send({ target: "background", type: "start-playback", playbackTarget: data?.settings.playbackTarget, windowId: tab?.windowId }); }}>おすすめミックスを再生</button>{playbackUnavailable && <p class="hint" id="playback-unavailable">{playbackUnavailable}</p>}</>}
      {preparing && <p id="youtube-preparing" role="status" class="hint">YouTube を準備しています…</p>}
      <Volume volume={data.state.volume} muted={data.state.muted} send={async (cmd, value) => {
        try {
          const reply = await chrome.runtime.sendMessage({ target: "background", type: "player-command", cmd, ...(value === undefined ? {} : { value }) });
          if (!reply?.ok) throw new Error(reply?.error ?? "応答がありませんでした。");
          await refresh.current();
        } catch (error) { setStatus(error instanceof Error ? error.message : "音量の変更に失敗しました。"); }
      }} />
      <PlayerExtras state={data.state} command={(cmd, value) => { void send({ target: "background", type: "player-command", cmd: cmd as Exclude<typeof cmd, "seek" | "select">, value }); }} sleep={value => { void send({ target: "background", type: "sleep-timer", value }); }} />
      {!preparing && data.state.needsGesture && <p class="hint">{data.state.output === "local" ? "▶ 再生を押してください。" : data.state.output === "embed" ? "サイドパネルの ▶ 再生を押してください。" : "プレーヤーのタブを開いて ▶ 再生を押してください。"}</p>}
      <div class="destinations">
        {data.state.playerTabOpen && <button class="player-tab text" disabled={pending} onClick={() => { void send({ target: "background", type: "open-player-tab" }); }}>プレーヤーのタブを開く</button>}
        <button disabled={pending} onClick={() => { void send({ target: "background", type: "open-dashboard" }); }}>ダッシュボードを開く</button>
      </div>
      <QuickSettings data={data} tabId={tab?.id} host={host} pending={pending} send={send} />
      <SpotifySettings clientId={data.spotify?.clientId ?? ""} connected={data.spotify?.connected ?? false} displayName={data.spotify?.displayName} error={data.spotify?.error} pending={pending} consentPending={Boolean(data.state.consentPending) || !data.settings.consent} send={(request, success) => send({ target: "background", ...request }, success)} />
      <a href="dashboard.html#settings-overlay" onClick={event => { event.preventDefault(); void send({ target: "background", type: "open-dashboard", settings: true }); }}>ダッシュボードの設定を開く</a>
    </> : <p role="status">読み込み中…</p>}
    <p role="status" aria-live="polite" class="status">{status || (pending ? "処理しています…" : "")}</p>
    <div role="status" aria-live="polite" class="completion-snackbar snackbar">{completion && <span class="snackbar-message">{completion.message}</span>}</div>
    <p class="hint shortcuts">再生 Alt+Shift+P · 次へ Alt+Shift+. · 前へ Alt+Shift+, · 表示 Alt+Shift+M<br />chrome://extensions/shortcuts で変更できます。</p>
  </main>;
}

void installTheme().ready.then(() => render(<App />, document.getElementById("app")!));

