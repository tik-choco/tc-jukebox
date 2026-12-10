import { localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { useState } from "preact/hooks";
import type { GlobalAiOffer } from "../shared/global-ai";

function duration(seconds?: number): string {
  if (seconds === undefined) return t("globalAiSongsUnknownDuration");
  const value = Math.floor(seconds);
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function GlobalAiSongs({ songs }: { songs: GlobalAiOffer[] }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const send = async (type: "global-ai-preview" | "global-ai-hide", song: GlobalAiOffer) => {
    setBusy(true);
    setMessage(type === "global-ai-preview" ? t("popupPreviewLoading") : "");
    try {
      const reply = await chrome.runtime.sendMessage({ target: "background", type, peer: song.peer, gid: song.gid });
      if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "dashboardFailed") : t("dashboardFailed"));
      setMessage(type === "global-ai-preview" ? t("globalAiSongsPreviewStarted") : t("globalAiSongsTrackHidden"));
    } catch (error) {
      setMessage(formatAppError(error, "dashboardFailed"));
    } finally { setBusy(false); }
  };
  return <section class="global-ai-songs panel" aria-labelledby="global-ai-heading">
    <h2 id="global-ai-heading">{t("globalAiSongsAITracksFromNearbyListenersPreviewsOnly")}</h2>
    <p class="description">{t("globalAiSongsAnonymousListenersPublishedTheseAITracksTheContent")}</p>
    {songs.length ? <div class="track-list">{songs.map(song => <article class="global-ai-song" key={`${song.peer}:${song.gid}`}>
      <h3>{song.title}</h3><p class="description">{duration(song.durationSec)}</p>
      <div class="actions"><button disabled={busy} onClick={() => void send("global-ai-preview", song)}>{t("globalAiSongsPreview")}</button><button disabled={busy} onClick={() => void send("global-ai-hide", song)}>{t("globalAiSongsHideThisTrack")}</button></div>
    </article>)}</div> : <p>{t("globalAiSongsNoTracksAvailableToPreview")}</p>}
    <p role="status" aria-live="polite">{message}</p>
  </section>;
}
