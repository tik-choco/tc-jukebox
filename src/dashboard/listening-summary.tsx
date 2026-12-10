import { useEffect, useMemo, useState } from "preact/hooks";
import { ChevronLeft, ChevronRight, Music } from "lucide";
import { sanitizeArtwork } from "../core/protocol";
import {
  isListeningLogKey, LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY, listeningLogMonthKey, localDateKey,
  oldestRetainedMonth, readListeningLogMeta, readListeningLogMonth, readListeningLogTracks,
} from "../core/listening-log";
import type { ListeningLogMeta, ListeningLogMonth, ListeningLogTracks } from "../core/listening-log";
import { listeningPeriodAt, summarizeListening } from "../core/listening-summary";
import type { ListeningPeriod, ListeningSummaryTrack } from "../core/listening-summary";
import type { LibraryEntry } from "../core/types";
import { confirmDialog } from "../shared/confirm-dialog";
import { Icon } from "../shared/icons";
import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import type { PlaylistSend } from "./playlist-picker";
import { QueueTrackActions } from "./queue-track-actions";

export interface ListeningLogView {
  meta?: ListeningLogMeta;
  tracks: ListeningLogTracks;
  months: Record<string, ListeningLogMonth>;
}

/**
 * Reads the on-device listening log for display. Months outside the retention window and days
 * before the start date are dropped, so a log read mid-erase or before startup pruning stays consistent.
 */
export async function readListeningLogView(storage: Pick<chrome.storage.StorageArea, "get">, now = Date.now()): Promise<ListeningLogView> {
  const stored = await storage.get([LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY]);
  const meta = readListeningLogMeta(stored[LISTENING_LOG_META_KEY]);
  if (!meta) return { tracks: {}, months: {} };
  const oldest = oldestRetainedMonth(now);
  const startDate = localDateKey(meta.startedAt);
  const months = meta.months.filter(month => month >= oldest && month >= startDate.slice(0, 7));
  const keys = months.map(listeningLogMonthKey);
  const values = keys.length ? await storage.get(keys) : {};
  return {
    meta,
    tracks: readListeningLogTracks(stored[LISTENING_LOG_TRACKS_KEY]),
    months: Object.fromEntries(months.map((month, at) => {
      const days = readListeningLogMonth(values[keys[at]], month);
      return [month, Object.fromEntries(Object.entries(days).filter(([date]) => date >= startDate))];
    })),
  };
}

function shiftPeriod(period: ListeningPeriod, step: number): ListeningPeriod {
  if (period.kind === "year") return { kind: "year", year: period.year + step };
  const index = period.year * 12 + period.month - 1 + step;
  return { kind: "month", year: Math.floor(index / 12), month: index % 12 + 1 };
}

function periodLabel(period: ListeningPeriod): string {
  const date = new Date(period.year, period.kind === "month" ? period.month - 1 : 0, 1);
  return date.toLocaleDateString(localizedLanguage(), period.kind === "month" ? { year: "numeric", month: "long" } : { year: "numeric" });
}

const formatCount = (value: number) => value.toLocaleString(localizedLanguage());
const playCount = (value: number) => t(value === 1 ? "summaryPlayCountOne" : "summaryPlayCount", formatCount(value));

export function ListeningSummaryPanel({ library, enabled, pending, send, onSettings, now = Date.now }: {
  library: readonly LibraryEntry[];
  enabled: boolean;
  pending: boolean;
  send: PlaylistSend;
  onSettings: () => void;
  now?: () => number;
}) {
  const [log, setLog] = useState<ListeningLogView>();
  const [failed, setFailed] = useState(false);
  const [period, setPeriod] = useState<ListeningPeriod>(() => listeningPeriodAt("month", now()));
  useEffect(() => {
    let active = true;
    let latest = 0;
    const load = () => {
      const request = ++latest;
      void readListeningLogView(chrome.storage.local, now()).then(view => {
        if (active && request === latest) { setLog(view); setFailed(false); }
      }, () => { if (active && request === latest) setFailed(true); });
    };
    // Only listening log keys matter here; library changes arrive through props.
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && Object.keys(changes).some(isListeningLogKey)) load();
    };
    chrome.storage.onChanged.addListener(changed);
    load();
    return () => { active = false; chrome.storage.onChanged.removeListener(changed); };
  }, []);
  const summary = useMemo(() => log && summarizeListening({ period, months: log.months, tracks: log.tracks, library: [...library],
    startedAt: log.meta?.startedAt, now: now() }), [log, period, library]);
  if (failed && !log) return <p role="alert" class="status-error">{t("summaryLoadFailed")}</p>;
  if (!summary) return null;
  const { range } = summary;
  const selectKind = (kind: ListeningPeriod["kind"]) => {
    if (kind === period.kind) return;
    if (kind === "year") { setPeriod({ kind, year: period.year }); return; }
    // Within a year, open its last month that can be shown.
    const latest = listeningPeriodAt("month", now());
    setPeriod(period.year >= latest.year ? latest : { kind, year: period.year, month: 12 });
  };
  // Without a start date the empty state already says nothing was recorded.
  const startedLabel = range.startedAt === undefined ? undefined
    : t("summaryStartedAt", new Date(range.startedAt).toLocaleDateString(localizedLanguage(), { year: "numeric", month: "long", day: "numeric" }));
  const clear = async () => {
    if (await confirmDialog({ title: t("summaryClearTitle"), description: t("summaryClearDescription"), confirmLabel: t("summaryClear"), danger: true })) {
      // Recording restarts now, so show the current period of the same kind.
      if (await send({ type: "listening-log-clear" }, t("summaryCleared"))) setPeriod(listeningPeriodAt(period.kind, now()));
    }
  };
  return <div class="listening-summary">
    <div class="section-toolbar listening-summary-toolbar">
      <div class="segmented" role="group" aria-label={t("summaryPeriodKind")}>
        {(["month", "year"] as const).map(kind => <button type="button" key={kind} aria-pressed={period.kind === kind} class={period.kind === kind ? "tonal" : ""}
          onClick={() => selectKind(kind)}>{kind === "month" ? t("summaryMonth") : t("summaryYear")}</button>)}
      </div>
      <div class="listening-summary-period">
        <button type="button" class="text" aria-label={t("summaryPrevious")} disabled={!range.canGoEarlier} onClick={() => setPeriod(shiftPeriod(period, -1))}><Icon icon={ChevronLeft} /></button>
        <h2 aria-live="polite">{periodLabel(period)}</h2>
        <button type="button" class="text" aria-label={t("summaryNext")} disabled={!range.canGoLater} onClick={() => setPeriod(shiftPeriod(period, 1))}><Icon icon={ChevronRight} /></button>
      </div>
    </div>
    <p class="description">{t("summaryPrivacy")}</p>
    {startedLabel && <p class="description listening-summary-start">{startedLabel}{range.partial && <> {period.kind === "month" ? t("summaryPartialMonth") : t("summaryPartialYear")}</>}</p>}
    {range.startedAt !== undefined && localDateKey(range.startedAt).slice(0, 7) < oldestRetainedMonth(now())
      && <p class="description listening-summary-retention">{t("summaryRetention")}</p>}
    {!enabled && <div class="notice panel listening-summary-off"><p>{t("summaryOff")}</p><button type="button" onClick={onSettings}>{t("summaryOpenSettings")}</button></div>}
    {range.beforeStart && range.startedAt !== undefined ? <p class="empty panel">{t("summaryBeforeStart")}</p>
      : summary.totalPlays === 0 ? <p class="empty panel">{range.startedAt === undefined ? t("summaryNotStarted") : t("summaryNoPlays")}</p>
      : <>
        <section aria-label={t("summaryStats")}>
          <dl class="listening-summary-stats">
            {([["summaryPlays", summary.totalPlays], ["summaryTracks", summary.trackCount], ["summaryArtists", summary.artistCount], ["summaryAdded", summary.addedCount]] as const)
              .map(([key, value]) => <div class="panel" key={key}><dt>{t(key)}</dt><dd>{formatCount(value)}</dd></div>)}
          </dl>
        </section>
        <section class="listening-summary-section" aria-labelledby="summary-top-tracks">
          <h2 id="summary-top-tracks">{t("summaryTopTracks")}</h2>
          <ol class="track-list">{summary.topTracks.map(song => <SummaryTrackRow key={song.keys[0]} song={song} pending={pending} send={send} />)}</ol>
        </section>
        {summary.topArtists.length > 0 && <section class="listening-summary-section" aria-labelledby="summary-top-artists">
          <h2 id="summary-top-artists">{t("summaryTopArtists")}</h2>
          <ol class="listening-summary-ranks">{summary.topArtists.map(item => <li key={item.name}><span>{item.name}</span><span class="description">{playCount(item.plays)}</span></li>)}</ol>
        </section>}
        {summary.topTags.length > 0 && <section class="listening-summary-section" aria-labelledby="summary-top-tags">
          <h2 id="summary-top-tags">{t("summaryTopTags")}</h2>
          <ol class="listening-summary-ranks">{summary.topTags.map(item => <li key={item.name}><span>{item.name}</span><span class="description">{playCount(item.plays)}</span></li>)}</ol>
        </section>}
      </>}
    <section class="panel settings-panel danger-zone listening-summary-clear" aria-labelledby="summary-clear-heading">
      <h2 id="summary-clear-heading">{t("summaryClearHeading")}</h2>
      <p class="description">{t("summaryClearSectionDescription")}</p>
      <button type="button" class="danger" disabled={pending} onClick={() => void clear()}>{t("summaryClear")}</button>
    </section>
  </div>;
}

function SummaryTrackRow({ song, pending, send }: { song: ListeningSummaryTrack; pending: boolean; send: PlaylistSend }) {
  const artwork = sanitizeArtwork(song.track?.artwork);
  return <li class="panel track-row state-layer listening-summary-track">
    <div class="artwork">{artwork ? <img src={artwork} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} /> : <Icon icon={Music} className="artwork-icon" />}</div>
    <div class="track-content">
      <h3 title={song.title}>{song.title}</h3>
      {song.artist && <p class="artist">{song.artist}</p>}
      <p class="track-source">{playCount(song.plays)}{!song.inLibrary && <>{t("dashboardReasonSeparator")}{t("summaryRemovedTrack")}</>}</p>
      {song.track && <div class="actions">
        <button type="button" class="text" disabled={pending} onClick={() => void send({ type: "play", source: "library", trackId: song.track!.id }, t("dashboardPlaybackStarted"))}>{t("dashboardPlay")}</button>
        <QueueTrackActions track={song.track} pending={pending} send={send} />
      </div>}
    </div>
  </li>;
}
