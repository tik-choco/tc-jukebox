import type { GlobalConnectionState } from "../shared/global-connection";
import { GlobalConnectionNotice } from "../shared/global-connection-notice";
import type { LocalData } from "../shared/storage";
import { localizedMessage as t } from "../shared/localized-message";
import { isSpotifyEnabled } from "../shared/spotify-config";

export type RecommendationEmptyReason = "globalOff" | "noTaste" | "noPeers" | "noRecommendations";

/** Why the Recommendations screen has nothing to show; undefined when there are recommendations. */
export function getRecommendationEmptyReason(
  state: Pick<LocalData, "consent" | "library" | "recommendations" | "onlinePeerIds">,
): RecommendationEmptyReason | undefined {
  if (!state.consent || state.consent.global === "off") return "globalOff";
  if (state.recommendations.length) return undefined;
  if (!state.library.some(entry => entry.liked || entry.track.tags.length > 0)) return "noTaste";
  return state.onlinePeerIds.length ? "noRecommendations" : "noPeers";
}

export function RecommendationEmpty({ reason, pending, connection, retryConnection, openPrivacy, openLibrary, openLibraryAdd, playMix, playSavedSong }: {
  reason: RecommendationEmptyReason;
  pending: boolean;
  connection: GlobalConnectionState;
  retryConnection: () => void;
  openPrivacy: () => void;
  openLibrary: () => void;
  openLibraryAdd: () => void;
  /** Omitted when there are no liked songs to play. */
  playMix?: () => void;
  playSavedSong?: () => void;
}) {
  return <div class="empty panel home-empty recommendation-empty" data-reason={reason}>
    {reason === "globalOff" && <>
      <p>{t("recsGlobalOff")}</p>
      <div class="actions">
        <button type="button" class="tonal" onClick={openLibraryAdd}>{t(isSpotifyEnabled() ? "homeAddUrl" : "homeAddUrlNoSpotify")}</button>
        <button type="button" onClick={openPrivacy}>{t("recsOpenPrivacy")}</button>
      </div>
    </>}
    {reason === "noTaste" && <>
      <p>{t("recsNoTaste")}</p>
      <div class="actions">
        <button type="button" class="tonal" onClick={openLibraryAdd}>{t(isSpotifyEnabled() ? "homeAddUrl" : "homeAddUrlNoSpotify")}</button>
        <button type="button" onClick={openPrivacy}>{t("homeEnableAutoImport")}</button>
      </div>
    </>}
    {(reason === "noPeers" || reason === "noRecommendations") && <>
      {connection === "connected"
        ? <p>{t(reason === "noPeers" ? "recsNoPeers" : "recsNoRecommendations")}</p>
        : <GlobalConnectionNotice state={connection} pending={pending} onRetry={retryConnection} />}
      <div class="actions">{playMix || playSavedSong
        ? <button type="button" class="tonal" onClick={playMix ?? playSavedSong}>{t(playMix ? "homePlayRecommendedMix" : "recsPlaySavedSong")}</button>
        : <button type="button" class="tonal" onClick={openLibrary}>{t("recsOpenLibrary")}</button>}</div>
    </>}
  </div>;
}
