import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import type { LibraryEntry } from "../core/types";
import { resolveTag } from "../core/tag-vocabulary";
import { playerTrackArtist } from "../shared/ai-songs";
import { normalizeMusicSearch, TRACK_ORIGINS, trackOrigin, type TrackOrigin } from "../shared/music-search";

export const LIBRARY_SORTS = {
  get newest() { return t("libraryViewDateAddedNewestFirst"); },
  get oldest() { return t("libraryViewDateAddedOldestFirst"); },
  get title() { return t("aiSongsRowTrackTitle"); },
  get artist() { return t("libraryViewArtist"); },
  get plays() { return t("libraryViewPlayCount"); },
  get lastPlayed() { return t("libraryViewLastPlayed"); },
} as const;
export type LibrarySort = keyof typeof LIBRARY_SORTS;
export interface LibraryView {
  query: string;
  sort: LibrarySort;
  liked: boolean;
  excludeDisliked: boolean;
  tags: string[];
  origins: TrackOrigin[];
}

export const DEFAULT_LIBRARY_VIEW: LibraryView = {
  query: "", sort: "newest", liked: false, excludeDisliked: false, tags: [], origins: [],
};
export const MAX_LIBRARY_QUERY = 200;
const STORAGE_KEY = "tc-jukebox.library-view.v1";
function libraryCollator(): Intl.Collator {
  return new Intl.Collator(localizedLanguage(), { numeric: true, sensitivity: "base" });
}

export function readLibraryView(): LibraryView {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (!value || typeof value !== "object") return DEFAULT_LIBRARY_VIEW;
    const { query, sort, liked, excludeDisliked, tags, origins } = value as Partial<LibraryView>;
    return {
      query: typeof query === "string" ? query.slice(0, MAX_LIBRARY_QUERY) : "",
      sort: typeof sort === "string" && Object.hasOwn(LIBRARY_SORTS, sort) ? sort : DEFAULT_LIBRARY_VIEW.sort,
      liked: liked === true,
      excludeDisliked: excludeDisliked === true,
      tags: Array.isArray(tags) ? [...new Set(tags.filter((tag): tag is string => typeof tag === "string" && !!tag))] : [],
      origins: Array.isArray(origins) ? TRACK_ORIGINS.filter(origin => origins.includes(origin)) : [],
    };
  } catch { return DEFAULT_LIBRARY_VIEW; }
}

export function writeLibraryView(view: LibraryView): void {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(view)); } catch { /* The view remains usable without browser storage. */ }
}

function resolvedTagKey(raw: string): string {
  return normalizeMusicSearch(resolveTag(raw).canonical ?? raw);
}
export function indexLibrary<T extends LibraryEntry>(library: readonly T[]) {
  const collator = libraryCollator();
  const labels = new Map<string, string>();
  const entries = library.map(entry => {
    const { track } = entry;
    const tags = new Set<string>();
    const searchTags = new Set<string>();
    for (const label of track.tags) {
      const search = normalizeMusicSearch(label);
      if (!search) continue;
      searchTags.add(search);
      tags.add(resolvedTagKey(label));
      if (!labels.has(search)) labels.set(search, label);
    }
    return { entry, title: normalizeMusicSearch(track.title), artist: normalizeMusicSearch(playerTrackArtist(track)), tags, searchTags: [...searchTags], origin: trackOrigin(track, entry.source) };
  });
  return {
    entries,
    tags: [...labels].sort(([a], [b]) => collator.compare(a, b)),
    hasLastPlayed: library.some(entry => entry.lastPlayedAt !== undefined),
  };
}

export function selectLibrary<T extends LibraryEntry>(index: ReturnType<typeof indexLibrary<T>>, view: LibraryView): T[] {
  const collator = libraryCollator();
  const query = normalizeMusicSearch(view.query);
  const selectedTags = view.tags.map(raw => ({ canonical: resolvedTagKey(raw), search: normalizeMusicSearch(raw) }));
  const matches = index.entries.filter(item =>
    (!query || item.title.includes(query) || item.artist.includes(query) || item.searchTags.some(tag => tag.includes(query)))
    && (!view.liked || item.entry.liked)
    && (!view.excludeDisliked || !item.entry.disliked)
    && (!view.origins.length || item.origin !== undefined && view.origins.includes(item.origin))
    && selectedTags.every(tag => item.tags.has(tag.canonical) || item.searchTags.includes(tag.search)));
  matches.sort((a, b) => {
    const newest = b.entry.addedAt - a.entry.addedAt;
    switch (view.sort) {
      case "oldest": return -newest;
      case "title": return collator.compare(a.title, b.title) || collator.compare(a.artist, b.artist) || newest;
      case "artist": return collator.compare(a.artist, b.artist) || collator.compare(a.title, b.title) || newest;
      case "plays": return b.entry.plays - a.entry.plays || newest;
      case "lastPlayed": return (b.entry.lastPlayedAt ?? -1) - (a.entry.lastPlayedAt ?? -1) || newest;
      default: return newest;
    }
  });
  return matches.map(item => item.entry);
}
