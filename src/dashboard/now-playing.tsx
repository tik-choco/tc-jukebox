import { Music, Pause, Play, SkipBack, SkipForward } from "lucide";
import { Icon } from "../shared/icons";
import { MotionIcon } from "../shared/motion-icon";
import { bindSliderMotion } from "../shared/motion";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LibraryEntry, Recommendation, Track } from "../core/types";
import { sanitizeArtwork } from "../core/protocol";
import { similarTracks } from "../core/similar";
import { playerTrackArtist } from "../shared/ai-songs";
import { createArtworkLighting } from "../shared/artwork-lighting";
import type { PlayerCommand, PlayerView, QueueResult } from "../shared/messages";
import { PlayerExtras } from "../shared/player-extras";
import { Lyrics } from "../shared/lyrics";
import { Volume } from "../popup/volume";
import type { PlaylistSend } from "./playlist-picker";
import { openDashboardQueue } from "./queue-dialog";
import { VisualizerPanel } from "./visualizer/panel";
import "./now-playing.css";

function time(seconds: number) {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function NowPlaying({ state, library, recommendations, send }: {
  state?: PlayerView; library: LibraryEntry[]; recommendations: Recommendation[]; send: PlaylistSend;
}) {
  const [queue, setQueue] = useState<Extract<QueueResult, { ok: true }>>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [starting, setStarting] = useState(false);
  const [seeking, setSeeking] = useState<number>();
  const [showVisualizer, setShowVisualizer] = useState(false);
  const artworkHost = useRef<HTMLElement>(null);
  const seekSlider = useRef<HTMLInputElement>(null);
  const lighting = useRef<ReturnType<typeof createArtworkLighting>>();
  const track = state?.current?.track;
  const preview = state?.preview;
  const preparing = starting || state?.preparing === true;
  useEffect(() => {
    if (seekSlider.current) return bindSliderMotion(seekSlider.current);
  }, [!!track, !!preview]);
  const artwork = !preview && sanitizeArtwork(track?.artwork);
  const similar = useMemo(() => track && !preview ? similarTracks(track, library, recommendations).slice(0, 6) : [], [track, preview, library, recommendations]);
  useEffect(() => {
    if (artworkHost.current && !lighting.current) lighting.current = createArtworkLighting(artworkHost.current);
    lighting.current?.(artwork || undefined);
  }, [artwork, !!track, !!preview]);
  useEffect(() => {
    let active = true;
    void chrome.runtime.sendMessage({ target: "background", type: "queue-state" }).then((reply: QueueResult) => {
      if (active && reply?.ok) setQueue(reply);
    }).catch(() => { if (active) setError("キューを取得できませんでした。"); });
    return () => { active = false; };
  }, [state?.queueRevision, state?.queueIndex]);
  useEffect(() => setSeeking(undefined), [track?.id, !!preview]);
  const request = async (message: object) => {
    setError("");
    try {
      const reply = await chrome.runtime.sendMessage({ target: "background", ...message });
      if (!reply?.ok) throw new Error(reply?.error ?? "再生操作に失敗しました。");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "再生操作に失敗しました。"); }
  };
  const command = async (cmd: PlayerCommand, value?: number) => {
    if (preparing && ["toggle", "next", "prev", "seek"].includes(cmd)) return;
    if (pending && !["seek", "volume", "mute"].includes(cmd)) return;
    const startsTab = cmd === "toggle" && !state?.playing && !preview && state?.playbackTarget === "tab" && !track?.localAudioId;
    if (startsTab) setStarting(true);
    setPending(true);
    try {
      await request(cmd === "toggle" && !state?.playing && !preview
        ? { type: "start-playback", playbackTarget: state?.playbackTarget }
        : { type: "player-command", cmd, ...(value === undefined ? {} : { value }) });
    } finally { if (startsTab) setStarting(false); setPending(false); }
  };
  if (!state || (!track && !preview)) return <section class="panel empty now-playing">曲を再生すると、ここに再生中の曲と歌詞が表示されます。</section>;
  const title = preview?.title ?? track?.title;
  const artist = preview ? "GLOBAL の AI 曲 (試聴)" : track && playerTrackArtist(track);
  const playing = preview?.playing ?? state.playing;
  const duration = preview?.duration ?? state.duration;
  const position = preview?.position ?? state.position;
  const librarySource = library.find(entry => entry.track.id === track?.id)?.source;
  const source = preview ? "GLOBAL の試聴" : track?.localAudioId ? "AI で作った曲" : state.sourceName ?? librarySource ??
    (track?.spotifyId || track?.id.startsWith("sp:") ? "Spotify" : track?.youtubeId || track?.id.startsWith("yt:") ? "YouTube" : "外部の音楽");
  const next = preview ? [] : queue?.queue.slice(queue.queueIndex + 1, queue.queueIndex + 7) ?? [];
  const select = (item: Track, index: number) => <li key={`${item.id}:${index}`}><span><strong>{item.title}</strong><span>{playerTrackArtist(item)}</span></span><button type="button" class="text" disabled={pending} aria-label={`${item.title} を再生`} onClick={() => void request({ type: "queue-select", index: (queue?.queueIndex ?? -1) + index + 1, revision: queue?.revision })}>再生</button></li>;
  return <div class="now-playing">
    <section class="panel now-playing-main" ref={artworkHost} aria-label="再生中の曲">
      <div class="now-playing-art" aria-hidden="true">{artwork ? <img src={artwork} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} /> : <Icon icon={Music} className="artwork-icon" />}</div>
      <div class="now-playing-details"><h2>{title}</h2><p class="artist">{artist}</p><p class="description">{source}</p></div>
      <label class="now-playing-seek">再生位置<input ref={seekSlider} class="motion-slider" type="range" min="0" max={duration || 0} step="0.1" value={seeking ?? position} aria-label="再生位置" disabled={preparing || !!preview || !duration} onInput={event => setSeeking(Number(event.currentTarget.value))} onChange={event => { void command("seek", Number(event.currentTarget.value)); setSeeking(undefined); }} /></label>
      <div class="now-playing-time"><span>{time(seeking ?? position)}</span><span>{time(duration)}</span></div>
      <div class="now-playing-transport" role="group" aria-label="再生操作">
        <button type="button" class="tonal playback-button" aria-label="前へ" disabled={pending || preparing || !!preview} onClick={() => void command("prev")}><Icon icon={SkipBack} /></button>
        <button type="button" class="filled playback-button playback-button--primary" aria-label={playing ? "一時停止" : "再生"} aria-pressed={playing} aria-describedby={preparing ? "now-playing-preparing" : undefined} disabled={pending || preparing || preview?.loading} onClick={() => void command("toggle")}><MotionIcon icon={playing ? Pause : Play} /></button>
        <button type="button" class="tonal playback-button" aria-label="次へ" disabled={pending || preparing || !!preview} onClick={() => void command("next")}><Icon icon={SkipForward} /></button>
      </div>
      {preparing && <p id="now-playing-preparing" class="motion-tide" role="status">YouTube を準備しています…</p>}
      <PlayerExtras state={state} command={(cmd, value) => { void command(cmd, value); }} sleep={value => { void request({ type: "sleep-timer", value }); }} />
      <Volume volume={state.volume} muted={state.muted} send={(cmd, value) => { void command(cmd, value); }} />
      {error && <p role="alert">{error}</p>}
    </section>
    <section class="panel now-playing-lyrics" aria-label="再生中の表示">
      <div class="segmented now-playing-display" role="group" aria-label="表示切り替え">
        <button type="button" class="tonal" aria-pressed={!showVisualizer} onClick={() => setShowVisualizer(false)}>歌詞</button>
        <button type="button" class="tonal" aria-pressed={showVisualizer} onClick={() => setShowVisualizer(true)}>ビジュアライザー</button>
      </div>
      {showVisualizer ? <VisualizerPanel sourceKey={`${preview?.title ?? track?.id}:${state.output}`} trackKey={preview ? `preview:${preview.title}` : track!.id} playing={playing} position={position} supported={!!state.output} />
        : <Lyrics state={state} onSeek={seconds => { void command("seek", seconds); }} />}
    </section>
    <section class="panel now-playing-list"><div class="section-toolbar"><h2>次に流れる曲</h2><button type="button" class="text" onClick={openDashboardQueue}>キューを編集</button></div>{next.length ? <ol>{next.map(select)}</ol> : <p class="description">次に流れる曲はありません。</p>}</section>
    <section class="panel now-playing-list"><h2>似た曲</h2>{similar.length ? <ul>{similar.map(item => <li key={item.track.id}><span><strong>{item.track.title}</strong><span>{playerTrackArtist(item.track)}</span></span><button type="button" class="text" aria-label={`${item.track.title} を再生`} onClick={() => void send({ type: "play", source: item.source, trackId: item.track.id }, "再生を開始しました。")}>再生</button></li>)}</ul> : <p class="description">ライブラリと届いているおすすめに似た曲がありません。</p>}</section>
  </div>;
}
