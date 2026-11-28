export const LYRICS_ORIGIN = "https://lrclib.net/*";
export const LYRICS_CONSENT_VERSION = 1;
export interface LyricsConsent { version: number; decidedAt: number; enabled: boolean }
export interface LyricsData { syncedLyrics?: string; plainLyrics?: string }
export type LyricsResult = { status: "disabled" | "unavailable" | "not-found" | "ready"; lyrics?: LyricsData };
export type LyricsRequest = { target: "background" } & (
  | { type: "lyrics-state" | "lyrics-get" }
  | { type: "lyrics-consent"; enabled: boolean; confirmed?: true }
);
export function validLyricsConsent(value: unknown): value is LyricsConsent {
  if (!value || typeof value !== "object") return false;
  const record = value as LyricsConsent;
  return record.version === LYRICS_CONSENT_VERSION && Number.isFinite(record.decidedAt)
    && record.decidedAt > 0 && record.enabled === true;
}
