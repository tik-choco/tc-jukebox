import { localizedMessage as t } from "./localized-message";
import type { MessageKey } from "./localized-message";
import type { PlayerView } from "./messages";
import { isAiSongTrack } from "./ai-songs";
import { formatAppError } from "./app-error";
import { confirmDialog } from "./confirm-dialog";
import { confirmLyricsUse } from "./lyrics-consent";
import { createLyricsView } from "./lyrics-view";
import {
  defaultLyricsTranslationView, LYRICS_TRANSLATION_PORT_PREFIX, LYRICS_TRANSLATION_VIEW_KEY, readLyricsTranslationView,
} from "./lyrics-types";
import type { LyricsTranslationConfirm, LyricsTranslationDisplay, LyricsTranslationResult, LyricsTranslationState, LyricsTranslationView } from "./lyrics-types";
import "./lyrics.css";

const READING_NAMES: Record<NonNullable<LyricsTranslationConfirm["reading"]>, MessageKey> = {
  hiragana: "lyricsTranslationReadingHiragana", pinyin: "lyricsTranslationReadingPinyin", romaja: "lyricsTranslationReadingRomaja",
};

/** The review shown before every send. Only text nodes; the lyrics themselves are not shown again here. */
export function confirmLyricsTranslation(confirm: LyricsTranslationConfirm): Promise<boolean> {
  const destination = confirm.mode === "room" ? t("aiSongsAINetworkRoom1", confirm.destination) : confirm.destination;
  const sent = [t(confirm.lines === 1 ? "lyricsTranslationItemLinesOne" : "lyricsTranslationItemLines", confirm.lines, confirm.characters)];
  if (confirm.apiKey) sent.push(t("aiConsentTheAPIKeyIsAlsoSentForAuthentication"));
  return confirmDialog({ title: t("lyricsTranslationConfirmTitle"), description: t("aiSongsChargesMayApply"),
    confirmLabel: t("lyricsTranslationConfirmSend"), sections: [
      { title: t("aiSongsRecipient"), items: [destination, t("aiSongsModel1", confirm.model || t("aiConsentChosenByTheProvider"))] },
      { title: t("aiSongsDataToSend"), items: sent },
      { title: t("textPlaylistNotSent"), items: [t("lyricsTranslationNotSentItems")] },
      { title: t("aiSongsPurpose"), items: [confirm.reading
        ? t("lyricsTranslationPurposeReading", t(READING_NAMES[confirm.reading])) : t("lyricsTranslationPurpose")] },
    ] });
}

function button(className: string, text: string): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = text;
  return element;
}

/** Keeps playback ticks local. Background requests happen on track or consent changes. */
export function createLyrics(onSeek: (time: number) => void) {
  const element = document.createElement("div");
  element.className = "lyrics";
  const view = createLyricsView(onSeek);
  const enable = document.createElement("button");
  enable.type = "button";
  enable.className = "tonal lyrics-enable";
  enable.textContent = t("lyricsControllerEnableLyrics");
  enable.hidden = true;
  // Translation and reading: one compact row above the lyrics.
  const bar = document.createElement("div");
  bar.className = "lyrics-translation";
  bar.hidden = true;
  const translate = button("tonal lyrics-translate", t("lyricsTranslationButton"));
  const showTranslation = button("text lyrics-translation-toggle", t("lyricsTranslationToggleTranslation"));
  const showReading = button("text lyrics-translation-toggle", t("lyricsTranslationToggleReading"));
  const status = document.createElement("span");
  status.className = "lyrics-translation-status";
  status.setAttribute("role", "status");
  const cancel = button("text lyrics-translation-cancel", t("commonCancel"));
  const retry = button("text lyrics-translation-retry", t("lyricsTranslationRetry"));
  bar.append(translate, showTranslation, showReading, status, cancel, retry);
  element.append(bar, view.element, enable);
  let state: PlayerView | undefined;
  let key = "";
  let revision = 0;
  let destroyed = false;
  let display: LyricsTranslationView = { ...defaultLyricsTranslationView };
  /** The translation request that is running, if any. */
  let running: { requestId: string; port?: chrome.runtime.Port } | undefined;
  let lyricsReady = false;
  const request = (message: Record<string, unknown>) => chrome.runtime.sendMessage({ target: "background", ...message });

  function setBar(mode: "hidden" | "button" | "result" | "sending" | "error", lines?: LyricsTranslationDisplay[], message = "") {
    bar.hidden = mode === "hidden";
    translate.hidden = mode !== "button";
    translate.disabled = false;
    const hasTranslation = mode === "result" && !!lines?.some(line => line.t);
    const hasReading = mode === "result" && !!lines?.some(line => line.r);
    showTranslation.hidden = !hasTranslation;
    showReading.hidden = !hasReading;
    status.textContent = message;
    status.hidden = !message;
    cancel.hidden = mode !== "sending";
    retry.hidden = mode !== "error";
  }
  function applyDisplay() {
    showTranslation.setAttribute("aria-pressed", String(display.translation));
    showReading.setAttribute("aria-pressed", String(display.reading));
    view.showTranslation(display);
  }
  applyDisplay();
  setBar("hidden");

  /** Drops a running request; the background stops it when the port closes or the cancel arrives. */
  function stopRunning() {
    const active = running;
    running = undefined;
    if (!active) return;
    try { active.port?.disconnect(); } catch { /* Already closed. */ }
    void request({ type: "lyrics-translation-cancel", requestId: active.requestId }).catch(() => {});
  }

  function showResult(trackId: string, lines: LyricsTranslationDisplay[]): boolean {
    if (state?.current?.track.id !== trackId || !view.translate(lines)) return false;
    setBar("result", lines);
    return true;
  }

  async function translationState(token: number): Promise<LyricsTranslationState | undefined> {
    const reply = await request({ type: "lyrics-translation-state" }) as LyricsTranslationState | undefined;
    if (destroyed || token !== revision) return;
    return reply && typeof reply === "object" && reply.available === true ? reply : { available: false };
  }

  /** Shows a cached result straight away, or the button that leads to the review. Never sends lyrics by itself. */
  async function loadTranslation(token = revision) {
    if (running || !lyricsReady) return;
    try {
      const reply = await translationState(token);
      if (!reply || running) return;
      if (!reply.available || reply.trackId !== state?.current?.track.id || reply.count !== view.lineCount()) {
        view.translate(undefined);
        setBar("hidden");
        return;
      }
      if ("lines" in reply) { if (!showResult(reply.trackId, reply.lines)) setBar("hidden"); return; }
      // An erased result is no longer shown.
      view.translate(undefined);
      setBar("button");
    } catch {
      if (!destroyed && token === revision) setBar("hidden");
    }
  }

  async function start() {
    const token = revision;
    translate.disabled = true;
    retry.disabled = true;
    try {
      // Fresh details for the review: the destination or the lyrics may have changed since the button appeared.
      const reply = await translationState(token);
      if (!reply) return;
      if (!reply.available || reply.trackId !== state?.current?.track.id || reply.count !== view.lineCount()) { setBar("hidden"); return; }
      if ("lines" in reply) { showResult(reply.trackId, reply.lines); return; }
      if (!await confirmLyricsTranslation(reply.confirm) || destroyed || token !== revision) return;
      const requestId = crypto.randomUUID();
      running = { requestId };
      // Closing the page drops this port, which stops the request in the background.
      try { running.port = chrome.runtime.connect({ name: `${LYRICS_TRANSLATION_PORT_PREFIX}${requestId}` }); } catch { /* The message alone still works. */ }
      setBar("sending", undefined, t("lyricsTranslationSending"));
      const result = await request({ type: "lyrics-translation-start", requestId, key: reply.key,
        consentTarget: reply.confirm.consentTarget, aiRevision: reply.confirm.aiRevision }) as LyricsTranslationResult | { ok: false } | undefined;
      if (running?.requestId !== requestId || destroyed || token !== revision) return;
      try { running.port?.disconnect(); } catch { /* Already closed. */ }
      running = undefined;
      if (!result?.ok) { setBar("error", undefined, formatAppError(result, "errLyricsTranslationFailed")); return; }
      // Ask again: the switch or AI approval may have changed while the request ran.
      const latest = await translationState(token);
      if (!latest) return;
      if (!latest.available || latest.trackId !== result.trackId) { view.translate(undefined); setBar("hidden"); return; }
      if (!showResult(result.trackId, "lines" in latest ? latest.lines : result.lines)) setBar("hidden");
    } catch (error) {
      if (destroyed || token !== revision) return;
      running = undefined;
      setBar("error", undefined, formatAppError(error, "errLyricsTranslationFailed"));
    } finally {
      translate.disabled = false;
      retry.disabled = false;
    }
  }
  translate.addEventListener("click", () => { void start(); });
  // A failed send is retried only when the listener asks, and the review is shown again.
  retry.addEventListener("click", () => { void start(); });
  cancel.addEventListener("click", () => {
    stopRunning();
    setBar("button", undefined, t("lyricsTranslationCanceled"));
  });
  const toggle = (name: keyof LyricsTranslationView) => {
    display = { ...display, [name]: !display[name] };
    applyDisplay();
    try { void chrome.storage.local.set({ [LYRICS_TRANSLATION_VIEW_KEY]: display }).catch(() => {}); } catch { /* Kept for this page only. */ }
  };
  showTranslation.addEventListener("click", () => toggle("translation"));
  showReading.addEventListener("click", () => toggle("reading"));
  try {
    void chrome.storage.local.get(LYRICS_TRANSLATION_VIEW_KEY).then(stored => {
      if (destroyed) return;
      display = readLyricsTranslationView(stored?.[LYRICS_TRANSLATION_VIEW_KEY]);
      applyDisplay();
    }).catch(() => {});
  } catch { /* Storage is unavailable; the defaults stay. */ }

  async function load() {
    const token = ++revision;
    stopRunning();
    lyricsReady = false;
    setBar("hidden");
    enable.hidden = true;
    view.show(undefined, t("lyricsControllerCheckingForLyrics"));
    const track = state?.current?.track;
    const excluded = state?.preview || (track && isAiSongTrack(track));
    if (!track || excluded) {
      view.show(undefined, excluded
        ? t("lyricsControllerLyricsAreUnavailableForAITracksAndPreviews") : t("lyricsControllerChooseATrackToSeeLyrics"));
      return;
    }
    try {
      const consent = await request({ type: "lyrics-state" });
      if (destroyed || token !== revision) return;
      if (!consent?.enabled) {
        view.show(undefined, consent?.needsReconfirmation === true
          ? t("lyricsControllerTheDescriptionOfDataSharingHasChangedAgree")
          : t("lyricsControllerLyricsAreOffEnablingThemSendsInformationAbout"));
        enable.textContent = consent?.needsReconfirmation === true ? t("lyricsControllerReviewDataToBeSent") : t("lyricsControllerEnableLyrics");
        enable.hidden = false;
        return;
      }
      enable.textContent = t("lyricsControllerEnableLyrics");
      const result = await request({ type: "lyrics-get" });
      if (destroyed || token !== revision) return;
      view.show(result?.status === "ready" ? result.lyrics : undefined,
        result?.status === "disabled" ? t("lyricsControllerLyricsAreOff") : t("lyricsControllerNoLyricsFound"));
      enable.hidden = result?.status !== "disabled";
      view.update(state?.position ?? 0);
      lyricsReady = result?.status === "ready";
      if (lyricsReady) await loadTranslation(token);
    } catch {
      if (!destroyed && token === revision) view.show(undefined, t("lyricsControllerCouldNotFetchLyrics"));
    }
  }
  enable.addEventListener("click", async () => {
    enable.disabled = true;
    try {
      if (await confirmLyricsUse()) {
        const result = await request({ type: "lyrics-consent", enabled: true, confirmed: true });
        if (result?.ok) await load();
        else view.show(undefined, t("lyricsControllerCouldNotEnableLyricsCheckTheBrowserPermissions"));
      }
    } catch { view.show(undefined, t("lyricsControllerCouldNotEnableLyrics")); }
    finally { enable.disabled = false; }
  });
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local") return;
    if ("lyricsConsent" in changes) { void load(); return; }
    if (LYRICS_TRANSLATION_VIEW_KEY in changes) {
      display = readLyricsTranslationView(changes[LYRICS_TRANSLATION_VIEW_KEY].newValue);
      applyDisplay();
    }
    const before = changes.settings?.oldValue as { lyricsTranslationEnabled?: unknown; ai?: { updatedAt?: unknown } } | undefined;
    const after = changes.settings?.newValue as typeof before;
    // The switch, AI approval, the AI settings or an erased cache can change what is offered; volume changes do not.
    if ("aiConsent" in changes || "lyricsTranslationCache" in changes && changes.lyricsTranslationCache.newValue === undefined
      || changes.settings && (before?.lyricsTranslationEnabled !== after?.lyricsTranslationEnabled || before?.ai?.updatedAt !== after?.ai?.updatedAt)) {
      if (!running) void loadTranslation();
    }
  };
  const removed = (permissions: chrome.permissions.Permissions) => {
    if (permissions.origins?.length) void load();
  };
  chrome.storage.onChanged.addListener(changed);
  chrome.permissions.onRemoved.addListener(removed);
  return {
    element,
    update(next: PlayerView) {
      state = next;
      const duration = next.current?.track.durationSec ?? next.duration;
      const nextKey = `${next.preview ? "preview" : next.current?.track.id ?? "none"}:${duration >= 1 && duration <= 3600}`;
      if (nextKey !== key) { key = nextKey; void load(); }
      view.update(next.position);
    },
    destroy() {
      destroyed = true;
      revision++;
      stopRunning();
      chrome.storage.onChanged.removeListener(changed);
      chrome.permissions.onRemoved.removeListener(removed);
      view.destroy();
      element.remove();
    },
  };
}
