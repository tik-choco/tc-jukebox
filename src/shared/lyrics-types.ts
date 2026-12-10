export const LYRICS_ORIGIN = "https://lrclib.net/*";
export const LYRICS_CONSENT_VERSION = 2;
export interface LyricsConsent { version: number; decidedAt: number; enabled: boolean }
export interface LyricsState { enabled: boolean; needsReconfirmation?: true }
export interface LyricsData { syncedLyrics?: string; plainLyrics?: string }
export type LyricsResult = { status: "disabled" | "unavailable" | "not-found" | "ready"; lyrics?: LyricsData };
export type LyricsRequest = { target: "background" } & (
  | { type: "lyrics-state" | "lyrics-get" }
  | { type: "lyrics-consent"; enabled: boolean; confirmed?: true }
);
export function validLyricsConsent(value: unknown): value is LyricsConsent {
  return enabledLyricsConsentAtVersion(value, LYRICS_CONSENT_VERSION);
}
export function lyricsConsentNeedsReconfirmation(value: unknown): boolean {
  return enabledLyricsConsentAtVersion(value, 1);
}
function enabledLyricsConsentAtVersion(value: unknown, version: number): value is LyricsConsent {
  if (!value || typeof value !== "object") return false;
  const record = value as LyricsConsent;
  return record.version === version && Number.isFinite(record.decidedAt)
    && record.decidedAt > 0 && record.enabled === true;
}

/** The port a page opens while a translation runs; closing the page drops it and stops the request. */
export const LYRICS_TRANSLATION_PORT_PREFIX = "lyrics-translation:";
/** Which of translation and reading are shown. Shared by every track; only these two flags are stored. */
export const LYRICS_TRANSLATION_VIEW_KEY = "lyricsTranslationView";
export interface LyricsTranslationView { translation: boolean; reading: boolean }
export const defaultLyricsTranslationView: LyricsTranslationView = { translation: true, reading: true };
export function readLyricsTranslationView(value: unknown): LyricsTranslationView {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return { translation: raw.translation !== false, reading: raw.reading !== false };
}

export interface LyricsTranslationDisplay { t?: string; r?: string }
/** What the review screen shows before a send. Built by the background from its own copy of the lyrics. */
export interface LyricsTranslationConfirm {
  mode: "room" | "http";
  /** The room ID or the API URL. */
  destination: string;
  model: string;
  apiKey: boolean;
  consentTarget: string;
  aiRevision: string;
  lines: number;
  characters: number;
  reading?: "hiragana" | "pinyin" | "romaja";
}
export type LyricsTranslationState =
  | { available: false }
  | { available: true; trackId: string; key: string; count: number; lines: LyricsTranslationDisplay[] }
  | { available: true; trackId: string; key: string; count: number; confirm: LyricsTranslationConfirm };
export type LyricsTranslationResult = { ok: true; requestId: string; trackId: string; key: string; count: number; lines: LyricsTranslationDisplay[] };
export type LyricsTranslationRequest = { target: "background" } & (
  | { type: "lyrics-translation-state" }
  | { type: "lyrics-translation-start"; requestId: string; key: string; consentTarget: string; aiRevision: string }
  | { type: "lyrics-translation-cancel"; requestId: string }
);
