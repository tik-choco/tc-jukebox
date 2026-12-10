import { localizedMessage as t } from "../shared/localized-message";
import type { DashboardResult, PlayerView } from "../shared/messages";
import { normalizeTag } from "../core/features";
import { isAiSongTrack } from "../shared/ai-songs";
import { createLyricsFetcher } from "../shared/lyrics-fetch";
import { pruneLyricsCache } from "../shared/lyrics-cache";
import { isStorageQuotaError } from "../shared/storage";
import { LYRICS_CONSENT_VERSION, LYRICS_ORIGIN, lyricsConsentNeedsReconfirmation, validLyricsConsent } from "../shared/lyrics-types";
import type { LyricsRequest, LyricsResult, LyricsState } from "../shared/lyrics-types";

export function createLyricsService(options: { storage: Pick<chrome.storage.StorageArea, "get" | "set" | "remove">;
  permissions: Pick<typeof chrome.permissions, "contains">; version: string; fetchImpl?: typeof fetch;
  now?: () => number; sleep?: (ms: number) => Promise<void>; isCurrent?: (trackId: string) => boolean }) {
  const now = options.now ?? Date.now;
  let generation = 0;
  let controller = new AbortController();
  const jobs = new Map<string, Promise<LyricsResult>>();
  let cacheWrites = Promise.resolve();
  let failedKey: string | undefined;
  const cancel = () => { generation++; controller.abort(); controller = new AbortController(); jobs.clear(); failedKey = undefined; };
  async function state(): Promise<LyricsState> {
    const stored = await options.storage.get("lyricsConsent");
    if (lyricsConsentNeedsReconfirmation(stored.lyricsConsent)) return { enabled: false, needsReconfirmation: true };
    return { enabled: validLyricsConsent(stored.lyricsConsent) && await options.permissions.contains({ origins: [LYRICS_ORIGIN] }) };
  }
  const enabled = async () => (await state()).enabled;
  const fetchLyrics = createLyricsFetcher({ ...options, allowed: enabled });
  async function consent(request: Extract<LyricsRequest, { type: "lyrics-consent" }>): Promise<DashboardResult> {
    cancel();
    const consentGeneration = generation;
    if (request.enabled !== false && (request.enabled !== true || request.confirmed !== true
      || !await options.permissions.contains({ origins: [LYRICS_ORIGIN] }))) return { ok: false, errorCode: "lyricsConsentAndAccessPermissionAreRequiredForLyrics", error: t("lyricsConsentAndAccessPermissionAreRequiredForLyrics") };
    if (consentGeneration !== generation) return { ok: false, errorCode: "lyricsLyricsSettingsChanged", error: t("lyricsLyricsSettingsChanged") };
    await options.storage.set({ lyricsConsent: { version: LYRICS_CONSENT_VERSION, decidedAt: now(), enabled: request.enabled } });
    return { ok: true };
  }
  async function get(view: PlayerView): Promise<LyricsResult> {
    const requestedGeneration = generation;
    if (!await enabled() || generation !== requestedGeneration) return { status: "disabled" };
    const track = view.current?.track;
    const duration = track?.durationSec ?? view.duration;
    if (!track || view.preview || isAiSongTrack(track) || !track.title.trim() || !track.artist.trim()
      || !Number.isFinite(duration) || duration < 1 || duration > 3600) return { status: "unavailable" };
    const metadata = { title: track.title.trim().slice(0, 200), artist: track.artist.trim().slice(0, 120),
      album: (track.album ?? "").trim().slice(0, 200), duration };
    const key = JSON.stringify([normalizeTag(metadata.title), normalizeTag(metadata.artist), normalizeTag(metadata.album), duration]);
    if (failedKey === key) return { status: "not-found" };
    failedKey = undefined;
    const active = jobs.get(key);
    if (active) return active;
    const signal = controller.signal;
    const operation = (async (): Promise<LyricsResult> => {
      const stored = await options.storage.get("lyricsCache");
      const cache = pruneLyricsCache(stored.lyricsCache, now());
      if (cache[key]) return signal.aborted || generation !== requestedGeneration || !await enabled()
        ? { status: "disabled" } : cache[key].result;
      let result: LyricsResult;
      try {
        const lyrics = await fetchLyrics(metadata, signal, () => options.isCurrent?.(track.id) ?? true);
        result = lyrics ? { status: "ready", lyrics } : { status: "not-found" };
      } catch {
        if (signal.aborted || generation !== requestedGeneration || !await enabled()) return { status: "disabled" };
        if (options.isCurrent && !options.isCurrent(track.id)) return { status: "unavailable" };
        failedKey = key;
        return { status: "not-found" };
      }
      if (signal.aborted || generation !== requestedGeneration || !await enabled()) return { status: "disabled" };
      if (options.isCurrent && !options.isCurrent(track.id)) return { status: "unavailable" };
      cacheWrites = cacheWrites.catch(() => {}).then(async () => {
        if (generation !== requestedGeneration || signal.aborted || options.isCurrent && !options.isCurrent(track.id)) return;
        const fresh = await options.storage.get("lyricsCache");
        if (generation !== requestedGeneration || signal.aborted || options.isCurrent && !options.isCurrent(track.id)) return;
        try {
          await options.storage.set({ lyricsCache: pruneLyricsCache({ ...pruneLyricsCache(fresh.lyricsCache, now()),
            [key]: { at: now(), result } }, now()) });
        } catch (error) {
          if (!isStorageQuotaError(error)) throw error;
        }
      });
      await cacheWrites;
      return result;
    })();
    jobs.set(key, operation);
    void operation.finally(() => { if (jobs.get(key) === operation) jobs.delete(key); }).catch(() => {});
    return operation;
  }
  async function clear() {
    cancel();
    await cacheWrites.catch(() => {});
    await options.storage.remove(["lyricsConsent", "lyricsCache"]);
  }
  async function prune() {
    const expected = generation;
    cacheWrites = cacheWrites.catch(() => {}).then(async () => {
      const stored = await options.storage.get("lyricsCache");
      if (expected !== generation || stored.lyricsCache === undefined) return;
      const cache = pruneLyricsCache(stored.lyricsCache, now());
      if (JSON.stringify(cache) !== JSON.stringify(stored.lyricsCache)) await options.storage.set({ lyricsCache: cache });
    });
    await cacheWrites;
  }
  async function permissionsRemoved() {
    cancel();
    const stored = await options.storage.get("lyricsConsent");
    if (validLyricsConsent(stored.lyricsConsent)
      && !await options.permissions.contains({ origins: [LYRICS_ORIGIN] })) {
      await consent({ target: "background", type: "lyrics-consent", enabled: false });
    }
  }
  return { enabled, state, consent, get, cancel, clear, prune, permissionsRemoved };
}
