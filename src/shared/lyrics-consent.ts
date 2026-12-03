import { localizedMessage as t } from "./localized-message";
import { confirmDialog } from "./confirm-dialog";
import { LYRICS_ORIGIN } from "./lyrics-types";

export function confirmLyricsUse(): Promise<boolean> {
  return confirmDialog({ title: t("lyricsConsentEnableLyricsLookup"), confirmLabel: t("lyricsConsentAgreeAndEnable"), sections: [
    { title: t("aiSongsRecipient"), items: ["LRCLIB (lrclib.net)"] },
    { title: t("aiSongsDataToSend"), items: [t("lyricsConsentCurrentTrackTitleArtistAlbumAndDuration"),
      t("lyricsConsentExtensionNameVersionAndProjectURLForClient")] },
    { title: t("aiSongsPurpose"), items: [t("lyricsConsentToDisplayLyrics")] },
    { title: t("lyricsConsentDataKeptPrivate"), items: [t("lyricsConsentLibraryPreferencesPlayHistoryNameAndDID"), t("lyricsConsentReferrerAndCookies")] },
  ], onConfirm: () => chrome.permissions.request({ origins: [LYRICS_ORIGIN] }) });
}

export async function setLyricsEnabled(enabled: boolean): Promise<boolean> {
  if (enabled && !await confirmLyricsUse()) return false;
  const result = await chrome.runtime.sendMessage({ target: "background", type: "lyrics-consent", enabled,
    ...(enabled ? { confirmed: true } : {}) });
  return result?.ok === true;
}
