import { localizedMessage as t } from "./localized-message";
import type { PlayerView } from "./messages";
import { isAiSongTrack } from "./ai-songs";
import { confirmLyricsUse } from "./lyrics-consent";
import { createLyricsView } from "./lyrics-view";
import "./lyrics.css";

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
  element.append(view.element, enable);
  let state: PlayerView | undefined;
  let key = "";
  let revision = 0;
  let destroyed = false;
  const request = (message: Record<string, unknown>) => chrome.runtime.sendMessage({ target: "background", ...message });
  async function load() {
    const token = ++revision;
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
    if (area === "local" && "lyricsConsent" in changes) void load();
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
      chrome.storage.onChanged.removeListener(changed);
      chrome.permissions.onRemoved.removeListener(removed);
      view.destroy();
      element.remove();
    },
  };
}
