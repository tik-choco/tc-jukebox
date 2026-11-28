import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { normalizeTags, tasteProfile, trackPosition } from "../core/features";
import { AXIS_LABELS } from "../core/lexicon";
import { peerSimilarities } from "../core/recommender";
import type { LibraryEntry, PeerState, Track, Vec3 } from "../core/types";
import type { DashboardRequest, DashboardResult, LibraryPatch, PlaylistMutationResult } from "../shared/messages";
import { anonymousPeerName, defaultSettings, normalizeOverlaySite, readLocal } from "../shared/storage";
import type { LocalData, Settings } from "../shared/storage";
import { ConsentPanel } from "./onboarding";
import { SpotifySettings } from "../shared/spotify-settings";
import { AiSettingsPanel } from "./ai-settings";
import { VaultSettingsPanel } from "./vault-settings";
import { FriendsPanel } from "./friends";
import { MixesPanel } from "./mixes";
import { PlaylistsPanel } from "./playlists";
import { AiSongsPanel } from "./ai-songs";
import type { GlobalAiOffer, GlobalAiCatalogView } from "../shared/global-ai";
import { PlaylistPicker } from "./playlist-picker";
import { emptyFriendState } from "../shared/friends";
import type { FriendReply } from "../shared/friends";
import { emptyPlaylists } from "../shared/playlists";
import "./style.css";

const defaults: LocalData = {
  library: [], peers: {}, recommendations: [], friendState: emptyFriendState(), mixes: [], mixTracks: {}, playlists: emptyPlaylists(),
  settings: defaultSettings, overlayVisibilityTokens: {}, player: { queue: [], queueIndex: -1, source: "mix" }, onlinePeerIds: [], network: "offline",
};
const tabs = ["ライブラリ", "おすすめ", "フレンド", "ミックス", "プレイリスト", "AI で作曲", "ピア", "好みマップ", "設定"] as const;
type Tab = typeof tabs[number] | "はじめに";
type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
type Command = WithoutTarget<DashboardRequest>;
type OverlayFocus = { host?: string; request: number };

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
  history.replaceState(history.state, "", location.pathname + location.search);
  return focus;
}

function App() {
  const [data, setData] = useState(defaults);
  const [globalAiSongs, setGlobalAiSongs] = useState<GlobalAiOffer[]>([]);
  const initialRead = useRef(true);
  const [overlayFocus, setOverlayFocus] = useState(overlayFocusFromHash);
  const [tab, setTab] = useState<Tab>(() => consumeWelcomeHash() ? "はじめに" : overlayFocus ? "設定" : "ライブラリ");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(0);
  const [url, setUrl] = useState("");
  const [tags, setTags] = useState("");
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
      setTab("設定");
    };
    const hashChanged = () => {
      if (consumeWelcomeHash()) { setTab("はじめに"); return; }
      const target = overlayFocusFromHash();
      if (target) focusSettings(target.host);
    };
    window.addEventListener("hashchange", hashChanged);
    return () => window.removeEventListener("hashchange", hashChanged);
  }, []);
  const friendSend = useCallback(async (message: Command): Promise<FriendReply | undefined> => {
    setPending(value => value + 1);
    setStatus("");
    try {
      const reply: FriendReply | undefined = await chrome.runtime.sendMessage({ target: "background", ...message, ...(["play", "friend-play", "start-playback"].includes(message.type) ? { playbackTarget: data.settings.playbackTarget } : {}) });
      if (!reply) throw new Error("応答がありませんでした。拡張機能を再読み込みしてください。");
      if (!reply.ok) throw new Error(reply.error);
      setStatus("処理しました。");
      return reply;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "処理に失敗しました。");
    } finally { setPending(value => value - 1); }
  }, [data.settings.playbackTarget]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const stored = await readLocal();
      if (active) {
        setData(stored);
        if (initialRead.current && !stored.consent && !location.hash && !overlayFocus) setTab("はじめに");
        initialRead.current = false;
      }
    };
    const changed = (_changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local") void load().catch(() => setStatus("データを読み込めませんでした。"));
    };
    chrome.storage.onChanged.addListener(changed);
    void load().catch(() => setStatus("データを読み込めませんでした。拡張機能を再読み込みしてください。"));
    return () => { active = false; chrome.storage.onChanged.removeListener(changed); };
  }, []);

  const send = useCallback(async (message: Command, success = "保存しました。", result?: (reply: Pick<PlaylistMutationResult, "playlist" | "deletedAt">) => void) => {
    setPending(value => value + 1);
    setStatus("");
    try {
      const reply: (DashboardResult | PlaylistMutationResult) | undefined = await chrome.runtime.sendMessage({ target: "background", ...message, ...(["play", "friend-play", "start-playback"].includes(message.type) ? { playbackTarget: data.settings.playbackTarget } : {}) });
      if (!reply) throw new Error("応答がありませんでした。拡張機能を再読み込みしてください。");
      if (!reply.ok) throw new Error(reply.error);
      setStatus(success);
      if (message.type === "clear-data") setTab("はじめに");
      result?.({ playlist: "playlist" in reply ? reply.playlist : undefined, deletedAt: "deletedAt" in reply ? reply.deletedAt : undefined });
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "処理に失敗しました。");
      return false;
    } finally { setPending(value => value - 1); }
  }, [data.settings.playbackTarget]);
  const peers = Object.values(data.peers);
  const consentPending = !data.consent;
  const globalEnabled = !!data.consent && data.consent.global !== "off";
  const play = (source: "library" | "recommendations" | "mix", trackId?: string) => void send({ type: "play", source, trackId }, "再生を開始しました。");
  const update = (trackId: string, patch: LibraryPatch) => void send({ type: "library-update", trackId, patch });
  const addTrack = (track: Track, liked = false) => void send({ type: "library-add", track, liked }, "ライブラリに追加しました。");
  const playlistAction = (track: Track) => <PlaylistPicker track={track} library={data.library} playlists={data.playlists} pending={pending > 0} send={send} />;

  return <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="dashboard.html" aria-label="TC Jukebox ホーム"><span class="wave" aria-hidden="true">▂▅▇▃▆</span> TC Jukebox</a>
      <nav aria-label="メインメニュー">{["はじめに" as const, ...tabs].map(name => <button type="button" key={name} class={tab === name ? "nav-item active" : "nav-item"} aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}>{name}</button>)}</nav>
      <div class="sidebar-summary"><span class={`connection-dot ${data.network}`} />{data.network === "online" ? (data.settings.showDeveloperInfo ? `近くのピア ${peers.filter(peer => peer.nearby && data.onlinePeerIds.includes(peer.id)).length} 人` : "オンライン") : data.network === "connecting" ? "接続中…" : data.network === "error" ? "接続エラー" : "オフライン"}</div>
    </aside>
    <main>
      <header class="page-header"><h1>{tab}</h1><button disabled={pending > 0} onClick={() => void send({ type: "start-playback" }, "再生を開始しました。")}>再生</button><span class="user-name">{data.settings.displayName}</span></header>
      {consentPending && tab !== "はじめに" && <p class="panel">共有・自動取り込み・AI を使う前に<button onClick={() => setTab("はじめに")}>はじめに</button>で設定してください。</p>}
      {tab === "はじめに" && <ConsentPanel consent={data.consent} pending={pending > 0} send={async (request, success) => { const saved = await send(request, success); if (saved) setTab("ライブラリ"); return saved; }} />}
      <div role="status" aria-live="polite" class={status || pending ? "status visible" : "status"}>{pending ? "処理中…" : status}</div>

      {tab === "ライブラリ" && <>
        <form class="add-form panel" onSubmit={async event => {
          event.preventDefault();
          if (await send({ type: "library-add", url: url.trim(), tags: parseTags(tags) }, "曲を追加しました。")) { setUrl(""); setTags(""); }
        }}>
          <p class="description">手動で追加すると、曲名・アーティストを iTunes / MusicBrainz / YouTube 検索へ送って曲情報を補完します。</p>
          <label>YouTube / Spotify の URL<input required type="url" value={url} onInput={event => setUrl(event.currentTarget.value)} placeholder="https://www.youtube.com/watch?v=…" /></label>
          <label>タグ<input value={tags} onInput={event => setTags(event.currentTarget.value)} placeholder="例　チル, ジャズ" /></label>
          <button class="primary" disabled={pending > 0} type="submit">曲を追加</button>
        </form>
        <div class="section-toolbar"><span>{data.library.length} 曲</span><div class="actions"><button disabled={!data.library.some(entry => entry.liked)} onClick={() => play("mix")}>ミックスを再生</button></div></div>
        {data.library.length > 0 && <p id="metadata-destinations" class="description">「情報を補完」を押すと、その曲の曲名・アーティストを iTunes / MusicBrainz / YouTube 検索へ送ります。</p>}
        <div class="track-list">{data.library.map(entry => <TrackRow key={entry.track.id} track={entry.track} source={entry.source}>
          {playlistAction(entry.track)}
          <div class="actions"><button onClick={() => play("library", entry.track.id)}>再生</button><button class={entry.liked ? "selected" : ""} aria-pressed={entry.liked} onClick={() => update(entry.track.id, { liked: !entry.liked, disliked: false })}>♥ いいね</button><button class={entry.disliked ? "selected" : ""} aria-pressed={entry.disliked} onClick={() => update(entry.track.id, { disliked: !entry.disliked, liked: false })}>好みでない</button>{!entry.track.localAudioId && <button class={entry.shared ? "selected" : ""} aria-pressed={entry.shared} onClick={() => update(entry.track.id, { shared: !entry.shared })}>{entry.shared ? "匿名で共有中" : "匿名で共有"}</button>}{!entry.track.localAudioId && <button aria-describedby="metadata-destinations" disabled={pending > 0 || (consentPending && entry.metadataPermission !== "manual")} onClick={() => void send({ type: "enrich", trackId: entry.track.id }, "曲情報を補完しました。")}>情報を補完</button>}<button class="danger subtle" onClick={() => { if (confirm(`「${entry.track.title}」をライブラリから削除しますか？`)) void send({ type: "library-remove", trackId: entry.track.id }, "曲を削除しました。"); }}>削除</button></div>
          {!entry.track.localAudioId && <label class="friend-visibility check"><input type="checkbox" checked={entry.friendHidden === true} onChange={event => update(entry.track.id, { friendHidden: event.currentTarget.checked })} />フレンドにも見せない</label>}
          <label class="tag-editor"><span>タグ</span><input key={entry.track.tags.join(",")} defaultValue={entry.track.tags.join(", ")} aria-label={`${entry.track.title} のタグ`} onBlur={event => { const next = parseTags(event.currentTarget.value); if (next.join(",") !== entry.track.tags.join(",")) update(entry.track.id, { tags: next }); }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} /></label>
        </TrackRow>)}</div>
        {!data.library.length && <Empty>YouTube / Spotify の URL から曲を追加できます。自動取り込みは「はじめに」で有効にできます。</Empty>}
      </>}

      {tab === "おすすめ" && <>
        {!globalEnabled && <p class="panel">GLOBAL のおすすめを使うには「はじめに」で受け取るだけ、または匿名で共有を選んでください。</p>}
        <div class="section-toolbar"><span>{data.recommendations.length} 曲</span><button class="primary" disabled={!globalEnabled || !data.recommendations.length} onClick={() => play("mix")}>おすすめミックスを再生</button></div>
        <div class="track-list">{(globalEnabled ? data.recommendations : []).map(item => <TrackRow key={item.track.id} track={item.track}>
          {playlistAction(item.track)}
          <p class="reasons">{item.reasons.length ? item.reasons.join(" ・ ") : "好みの近いピアから届いた曲"}<span class="score">スコア {Math.round(item.score * 100)}%</span></p>
          <div class="actions"><button onClick={() => play("recommendations", item.track.id)}>再生</button><button onClick={() => addTrack(item.track, true)}>♥ いいね</button><button onClick={() => addTrack(item.track)}>ライブラリへ追加</button></div>
        </TrackRow>)}</div>
        {!data.recommendations.length && <Empty>ライブラリにいいねを付けると、ピアの共有曲からおすすめが届きます。</Empty>}
      </>}

      {tab === "ピア" && <>
        <p class="description">好みが近いピアと、共有された曲を表示します。</p>
        <div class="peer-list">{peerSimilarities(data.library, peers).sort((a, b) => b.sim - a.sim).map(({ peer, sim }) => <article class="panel peer-row" key={peer.id}><div class="peer-avatar" aria-hidden="true">♪</div><div class="peer-details"><h2>{anonymousPeerName(peer.id)}</h2><p>{data.onlinePeerIds.includes(peer.id) ? peer.nearby ? "近く・オンライン" : "オンライン" : "オフライン"} ・ 共有 {peer.tracks.length} 曲</p><p>最終確認 {new Date(peer.lastSeen).toLocaleString("ja-JP")}</p></div><div class="similarity"><strong>{Math.round(Math.min(1, sim) * 100)}%</strong><span>類似度</span></div></article>)}</div>
        {!peers.length && <Empty>ピアを探しています。接続すると共有リストがここに表示されます。</Empty>}
      </>}

      {tab === "フレンド" && <FriendsPanel state={data.friendState ?? emptyFriendState()} status={data.friendStatus} pending={pending > 0 || consentPending} send={friendSend} addTrack={addTrack} renderTrack={(track, children) => <TrackRow track={track}>{children}{playlistAction(track)}</TrackRow>} />}
      {tab === "ミックス" && <MixesPanel mixes={data.mixes ?? []} tracks={data.mixTracks ?? {}} friends={data.friendState ?? emptyFriendState()} selfName={data.settings.displayName} pending={pending > 0 || consentPending} send={send} playlistAction={playlistAction} />}
      {tab === "プレイリスト" && <PlaylistsPanel playlists={data.playlists} pending={pending > 0} send={send} />}
      {tab === "AI で作曲" && <AiSongsPanel data={data} globalAiSongs={globalAiSongs} onSettings={() => setTab("設定")} playlistAction={playlistAction} />}
      {tab === "好みマップ" && <TasteMap library={data.library} peers={peers} />}
      {tab === "設定" && <SettingsForm consent={data.consent} aiConsent={data.aiConsent} settings={data.settings} did={data.did} overlayFocus={overlayFocus} aiStatus={data.aiStatus} connected={Boolean(data.spotifyAuth)} spotifyDisplayName={data.spotifyAuth?.displayName} pending={pending > 0} send={send} />}
    </main>
  </div>;
}

function parseTags(value: string) { return normalizeTags(value.split(/[,、\n]/)); }

function TrackRow({ track, source, children }: { track: Track; source?: string; children: preact.ComponentChildren }) {
  return <article class="panel track-row"><div class="artwork">{track.artwork ? <img src={track.artwork} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} /> : <span aria-hidden="true">♪</span>}</div><div class="track-content"><h2 title={track.title}>{track.title}</h2><p class="artist">{track.artist}</p>{track.localAudioId && <p class="track-source">AI で作った曲</p>}{source && <p class="track-source">{source} で再生</p>}{children}</div></article>;
}

function Empty({ children }: { children: preact.ComponentChildren }) { return <p class="empty panel">{children}</p>; }

function SettingsForm({ consent, aiConsent, settings, did, overlayFocus, aiStatus, connected, spotifyDisplayName, pending, send }: { consent?: LocalData["consent"]; aiConsent?: LocalData["aiConsent"]; settings: Settings; did?: string; overlayFocus?: OverlayFocus; aiStatus: LocalData["aiStatus"]; connected: boolean; spotifyDisplayName?: string; pending: boolean; send: (message: Command, success?: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(settings);
  const [siteInput, setSiteInput] = useState("");
  useEffect(() => setDraft(previous => ({ ...previous, displayName: settings.displayName })), [settings.displayName]);
  useEffect(() => setDraft(previous => ({ ...previous, spotifyClientId: settings.spotifyClientId })), [settings.spotifyClientId]);
  useEffect(() => setDraft(previous => ({ ...previous, shareByDefault: settings.shareByDefault, autoImport: settings.autoImport, overlayEnabled: settings.overlayEnabled, showDeveloperInfo: settings.showDeveloperInfo })), [settings.shareByDefault, settings.autoImport, settings.overlayEnabled, settings.showDeveloperInfo]);
  useEffect(() => setDraft(previous => ({ ...previous, playbackTarget: settings.playbackTarget })), [settings.playbackTarget]);
  const hiddenSites = settings.overlayHiddenSites;
  const siteToHide = normalizeOverlaySite(siteInput.trim());
  const focusHost = overlayFocus?.host;
  const focusGlobal = overlayFocus !== undefined && focusHost === undefined;
  const focusSite = focusHost !== undefined && hiddenSites.includes(focusHost);
  useEffect(() => {
    if (!overlayFocus) return;
    const target = document.querySelector(".settings-layout .overlay-highlight");
    target?.scrollIntoView?.({ block: "center", behavior: "instant" });
    target?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
  }, [overlayFocus, focusSite]);
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  const setQuickSetting = async (key: "shareByDefault" | "autoImport" | "overlayEnabled" | "showDeveloperInfo", value: boolean) => {
    if (await send({ type: "settings-update", settings: { [key]: value } })) set(key, value);
  };
  const save = () => {
    const { displayName, spotifyClientId } = draft;
    return send({ type: "settings-update", settings: { displayName, spotifyClientId } });
  };
  return <div class="settings-layout">
    <ConsentPanel consent={consent} pending={pending} send={send} />
    <form class="panel settings-panel" onSubmit={event => { event.preventDefault(); void save(); }}><h2>基本設定</h2><p class="description">自分の DID {did ? `${did.slice(0, 18)}…${did.slice(-8)}` : "未生成"}</p>{!did && <p class="description">DID の生成には Chrome または Edge 137 以降が必要です。</p>}<label>フレンドに表示する名前<input required maxLength={80} value={draft.displayName} onInput={event => set("displayName", event.currentTarget.value)} /></label><label class="check"><input type="checkbox" checked={draft.shareByDefault} disabled={pending || !consent || consent.global !== "share"} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = draft.shareByDefault; void setQuickSetting("shareByDefault", value); }} />新しく追加する曲を匿名で共有する</label>
      <label id="overlay-enabled" class={`check overlay-setting${focusGlobal ? " overlay-highlight" : ""}`}>
        <input type="checkbox" checked={draft.overlayEnabled} disabled={pending} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = draft.overlayEnabled; void setQuickSetting("overlayEnabled", value); }} />
        ミニプレーヤーを表示する
      </label>
      <label>再生のしかた<select value={draft.playbackTarget} disabled={pending} onChange={event => {
        const playbackTarget = event.currentTarget.value === "panel" ? "panel" : "tab";
        event.currentTarget.value = draft.playbackTarget;
        void send({ type: "settings-update", settings: { playbackTarget } }).then(saved => { if (saved) set("playbackTarget", playbackTarget); });
      }}>
        <option value="tab">裏の YouTube タブ (ミニプレーヤーから操作)</option>
        <option value="panel">サイドパネル</option>
      </select></label>
      <p class="description">どちらの再生方法も、閲覧中のサイトを YouTube に伝えません。</p>
      <label class="check"><input id="show-developer-info" type="checkbox" checked={draft.showDeveloperInfo === true} disabled={pending} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = draft.showDeveloperInfo === true; void setQuickSetting("showDeveloperInfo", value); }} />開発者向けの情報を表示する (近くのピアの数など)</label>
      <button class="primary" disabled={pending}>設定を保存</button>
    </form>
    <section class="panel settings-panel" aria-labelledby="overlay-hidden-sites-heading">
      <h2 id="overlay-hidden-sites-heading">表示しないサイト</h2>
      <form onSubmit={event => {
        event.preventDefault();
        if (!siteToHide || pending) return;
        void send({ type: "overlay-hide", scope: "site", host: siteToHide }, "このサイトのミニプレーヤーを非表示にしました。").then(saved => { if (saved) setSiteInput(""); });
      }}>
        <label>サイト名<input value={siteInput} onInput={event => setSiteInput(event.currentTarget.value)} placeholder="example.com" autoComplete="off" spellcheck={false} aria-describedby="overlay-site-input-help" /></label>
        <p id="overlay-site-input-help" class="description">ドメイン名を入力してください。{siteInput && !siteToHide ? "URL やパスを含めずに入力してください。" : ""}</p>
        <button disabled={pending || !siteToHide || hiddenSites.includes(siteToHide)}>このサイトでは表示しない</button>
      </form>
      {hiddenSites.length ? <ul class="overlay-hidden-sites">{hiddenSites.map((host, index) => {
        const nameId = `overlay-hidden-site-name-${index}`;
        return <li key={host} class={focusHost === host ? "overlay-highlight" : ""}>
          <span id={nameId}>{host}</span>
          <button disabled={pending} aria-describedby={nameId}
            onClick={() => void send({ type: "overlay-unhide", scope: "site", host }, "表示しないサイト一覧から削除しました。")}>
            再表示
          </button>
        </li>;
      })}</ul> : <p class="description">表示しないサイトはありません。</p>}
    </section>
    <SpotifySettings clientId={settings.spotifyClientId} connected={connected} displayName={spotifyDisplayName} pending={pending} consentPending={!consent} send={send} />
    <AiSettingsPanel consentPending={!consent} aiConsent={aiConsent} settings={settings.ai} taggingEnabled={settings.aiTaggingEnabled} status={aiStatus} pending={pending} send={send} />
    <fieldset disabled={!consent}><VaultSettingsPanel /></fieldset>
    <section class="panel settings-panel danger-zone"><h2>データの消去</h2><p class="description">ライブラリ、ピア、フレンド、招待リンク、ミックス、プレイリスト、設定、Spotify の接続情報をこのブラウザーから消去します。すべての通信を停止し、端末内の鍵・招待・保管庫の設定とコード・同意の記録も消去します。</p><button class="danger" disabled={pending} onClick={() => { if (confirm("ライブラリ・ピア・フレンド・招待リンク・ミックス・プレイリスト・設定・Spotify の接続情報をすべて消去しますか？ この操作は元に戻せません。")) void send({ type: "clear-data" }, "すべてのデータを消去しました。"); }}>すべてのデータを消去</button></section>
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
    draw.current = () => {
      const { width, height } = surface.getBoundingClientRect();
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
      ctx.lineWidth = 1; ctx.font = '12px "Segoe UI", sans-serif';
      for (let axis = 0; axis < 3; axis++) {
        const start: Vec3 = [0, 0, 0], end: Vec3 = [0, 0, 0]; start[axis] = -1.25; end[axis] = 1.25;
        const a = project(start), b = project(end);
        ctx.strokeStyle = "#454451"; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.fillStyle = "#b8b8c4"; ctx.fillText(AXIS_LABELS[axis], Math.min(width - 80, Math.max(8, b.x + 9)), Math.max(18, b.y));
      }
      const points = [
        ...library.filter(entry => entry.liked).map(entry => ({ position: trackPosition(entry.track), color: "#7e879d", size: 3, label: "" })),
        ...peers.map(peer => ({ position: peer.profile.position, color: peer.nearby ? "#a4dcc7" : "#7e90c5", size: peer.nearby ? 6 : 4, label: peer.name })),
        { position: me, color: "#b7a3ff", size: 9, label: "自分" },
      ].map(point => ({ ...point, projected: project(point.position) })).sort((a, b) => a.projected.depth - b.projected.depth);
      for (const point of points) {
        ctx.fillStyle = point.color; ctx.beginPath(); ctx.arc(point.projected.x, point.projected.y, point.size, 0, Math.PI * 2); ctx.fill();
        if (point.label) ctx.fillText(point.label.slice(0, 24), point.projected.x + point.size + 5, point.projected.y + 4);
      }
    };
    const resize = new ResizeObserver(() => draw.current()); resize.observe(surface); draw.current();
    return () => resize.disconnect();
  }, [library, peers]);
  const pointer = useRef<{ x: number; y: number }>();
  return <section class="panel map-panel"><div class="section-toolbar"><p class="description">ドラッグして回転できます。</p><button onClick={() => { angle.current = { yaw: -0.45, pitch: 0.3 }; draw.current(); }}>向きをリセット</button></div><canvas ref={canvas} tabIndex={0} aria-label="好みの3次元散布図。矢印キーでも回転できます。" onPointerDown={event => { pointer.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => { if (!pointer.current) return; angle.current.yaw += (event.clientX - pointer.current.x) * 0.008; angle.current.pitch = Math.max(-1.4, Math.min(1.4, angle.current.pitch + (event.clientY - pointer.current.y) * 0.008)); pointer.current = { x: event.clientX, y: event.clientY }; draw.current(); }} onPointerUp={() => { pointer.current = undefined; }} onPointerCancel={() => { pointer.current = undefined; }} onKeyDown={event => { if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return; event.preventDefault(); angle.current.yaw += event.key === "ArrowLeft" ? -0.1 : event.key === "ArrowRight" ? 0.1 : 0; angle.current.pitch += event.key === "ArrowUp" ? -0.1 : event.key === "ArrowDown" ? 0.1 : 0; draw.current(); }} /><div class="legend"><span><i class="self" />自分</span><span><i class="near" />近くのピア</span><span><i class="peer" />ピア</span><span><i class="track" />いいねした曲</span></div></section>;
}

render(<App />, document.getElementById("app")!);
