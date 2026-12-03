import { Odometer } from "../shared/odometer";
import { Check } from "lucide";
import { Icon } from "../shared/icons";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { normalizeMusicSearch, TRACK_ORIGINS, type TrackOrigin } from "../shared/music-search";
import type { LocalLibraryEntry } from "../shared/storage";
import { DEFAULT_LIBRARY_VIEW, indexLibrary, LIBRARY_SORTS, MAX_LIBRARY_QUERY, readLibraryView, selectLibrary, writeLibraryView } from "./library-view";
import type { LibrarySort, LibraryView } from "./library-view";

const PAGE_SIZE = 40;
const TAG_PAGE_SIZE = 24;
const ORIGIN_LABELS: Record<TrackOrigin, string> = { youtube: "YouTube", spotify: "Spotify", ai: "AI 曲" };

function toggle<T>(values: T[], item: T): T[] {
  return values.includes(item) ? values.filter(value => value !== item) : [...values, item];
}

export function LibraryBrowser({ library, renderRow, mixAction, help, shownTrack, clearShownTrack }: {
  library: readonly LocalLibraryEntry[];
  renderRow: (entry: LocalLibraryEntry) => ComponentChildren;
  mixAction: ComponentChildren;
  help: ComponentChildren;
  shownTrack?: { id: string };
  clearShownTrack?: () => void;
}) {
  const [view, setView] = useState(readLibraryView);
  const { sort, liked, excludeDisliked, tags, origins } = view;
  const [query, setQuery] = useState(view.query);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [tagLimit, setTagLimit] = useState(TAG_PAGE_SIZE);
  const index = useMemo(() => indexLibrary(library), [library]);
  const activeSort = sort === "lastPlayed" && !index.hasLastPlayed ? DEFAULT_LIBRARY_VIEW.sort : sort;
  const filteredResults = useMemo(() => selectLibrary(index, { query, sort: activeSort, liked, excludeDisliked, tags, origins }),
    [index, query, activeSort, liked, excludeDisliked, tags, origins]);
  const shownEntry = shownTrack && (library.find(entry => entry.track.id === shownTrack.id)
    ?? library.find(entry => entry.aliasKeys?.includes(shownTrack.id)));
  const results = shownEntry ? [shownEntry] : filteredResults;
  const trackList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shownTrack || !shownEntry) return;
    trackList.current?.focus();
    trackList.current?.scrollIntoView({ block: "nearest" });
  }, [shownTrack, shownEntry?.track.id]);
  const visibleTags = useMemo(() => {
    const visible = new Map(index.tags.slice(0, tagLimit));
    for (const raw of tags) {
      const tag = normalizeMusicSearch(raw);
      if (!visible.has(tag)) visible.set(tag, raw);
    }
    return visible;
  }, [index, tagLimit, tags]);
  const selectedTags = new Set(tags.map(normalizeMusicSearch));

  useEffect(() => writeLibraryView(view), [view]);
  useEffect(() => {
    if (view.query === query) return;
    const timer = setTimeout(() => { setQuery(view.query); setLimit(PAGE_SIZE); }, 100);
    return () => clearTimeout(timer);
  }, [view.query, query]);

  function update(patch: Partial<LibraryView>) {
    clearShownTrack?.();
    setView(previous => ({ ...previous, ...patch }));
    setLimit(PAGE_SIZE);
  }

  const hasFilters = Boolean(shownEntry || view.query || liked || excludeDisliked || tags.length || origins.length);
  return <>
    <section class="panel library-browser" aria-label="ライブラリの検索と絞り込み">
      <div class="library-fields">
        <label>曲名・アーティスト・タグを検索<input id="library-search" type="search" value={view.query} maxLength={MAX_LIBRARY_QUERY} onInput={event => {
          clearShownTrack?.();
          const value = event.currentTarget.value;
          setView(previous => ({ ...previous, query: value }));
        }} /></label>
        <label>並べ替え<select value={activeSort} onChange={event => update({ sort: event.currentTarget.value as LibrarySort })}>
          {Object.entries(LIBRARY_SORTS).filter(([key]) => key !== "lastPlayed" || index.hasLastPlayed)
            .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      </div>
      <div class="library-filters">
        <div class="filter-chip-group" role="group" aria-label="好み">
          <FilterChip selected={liked} onClick={() => update({ liked: !liked })}>いいね</FilterChip>
          <FilterChip selected={excludeDisliked} onClick={() => update({ excludeDisliked: !excludeDisliked })}>好みでないを除く</FilterChip>
        </div>
        <div class="filter-chip-group" role="group" aria-label="出どころ">
          {TRACK_ORIGINS.map(origin => <FilterChip key={origin} selected={origins.includes(origin)}
            onClick={() => update({ origins: toggle(origins, origin) })}>{ORIGIN_LABELS[origin]}</FilterChip>)}
        </div>
        <button class="text" type="button" disabled={!hasFilters} onClick={() => {
          setQuery("");
          update({ ...DEFAULT_LIBRARY_VIEW, sort: activeSort });
        }}>絞り込みを解除</button>
      </div>
      {!!visibleTags.size && <details class="library-tags">
        <summary>タグ{tags.length ? `（${tags.length} 件選択）` : ""}</summary>
        <div class="filter-chip-group" role="group" aria-label="タグ">
          {[...visibleTags].map(([tag, label]) => <FilterChip key={tag} selected={selectedTags.has(tag)}
            onClick={() => update({ tags: selectedTags.has(tag)
              ? tags.filter(raw => normalizeMusicSearch(raw) !== tag) : [...tags, tag] })}>{label}</FilterChip>)}
          {tagLimit < index.tags.length && <button class="text" type="button" onClick={() => setTagLimit(value => value + TAG_PAGE_SIZE)}>さらにタグを表示</button>}
        </div>
      </details>}
    </section>
    <div class="section-toolbar"><span role="status" aria-live="polite"><Odometer value={results.length} suffix=" 曲" />{results.length !== library.length && <> / 全 <Odometer value={library.length} suffix=" 曲" /></>}</span>{mixAction}</div>
    {help}
    <div class="track-list" ref={trackList} tabIndex={shownEntry ? -1 : undefined}>{results.slice(0, limit).map(renderRow)}</div>
    {results.length > limit && <button class="tonal library-more" type="button" onClick={() => setLimit(value => value + PAGE_SIZE)}>さらに表示（残り {results.length - limit} 曲）</button>}
    {!results.length && <p class="empty panel">{library.length ? "条件に一致する曲がありません。" : <>YouTube / Spotify の URL から曲を追加できます。自動取り込みは「<a href="#settings/privacy">プライバシー</a>」で有効にできます。</>}</p>}
  </>;
}

function FilterChip({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ComponentChildren }) {
  return <button class="filter-chip state-layer" type="button" aria-pressed={selected} onClick={onClick}>
    {selected && <><Icon icon={Check} />{" "}</>}{children}
  </button>;
}
