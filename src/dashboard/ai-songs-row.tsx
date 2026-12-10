import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { confirmDialog } from "../shared/confirm-dialog";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AiSong } from "../shared/ai-songs";
import { shortDid } from "../shared/friends";
import { DEFAULT_MAX_PART_BYTES } from "@tik-choco/mistvault";
import { MAX_GLOBAL_AI_SONG_BYTES } from "../shared/global-ai";

export function AiSongRow({ song, backup, pending, sharingAllowed, globalSharingAllowed, send, children }: {
  song: AiSong;
  backup?: { updatedAt: number; status: "synced" | "too-large" };
  pending: boolean;
  sharingAllowed: boolean;
  globalSharingAllowed: boolean;
  send: (request: { type: string; id?: string; title?: string; visibility?: "private" | "friends"; globalShare?: boolean }) => Promise<boolean>;
  children: ComponentChildren;
}) {
  const [title, setTitle] = useState(song.title);
  const globalTooLarge = song.bytes > MAX_GLOBAL_AI_SONG_BYTES;
  useEffect(() => setTitle(song.title), [song.title]);
  const backupLabel = song.bytes > DEFAULT_MAX_PART_BYTES || backup?.status === "too-large" ? t("aiSongsRowTooLargeToSendOrBackUpSaved")
    : backup?.status === "synced" && backup.updatedAt === song.updatedAt ? t("aiSongsRowSynced") : t("aiSongsRowNotSynced");
  return <article class="panel ai-song-row">
    <h2>{song.title}</h2><p class="description">{song.source ? t("aiSongsRowFriendSAITrack1", song.source.name.trim() || shortDid(song.source.did)) : t("dashboardAiTrack")}{t("dashboardReasonSeparator")}{(song.bytes / 1024 / 1024).toFixed(2)}{t("aiSongsRowMiB")}{new Date(song.createdAt).toLocaleString(localizedLanguage())}</p>
    <p class="description">{t("aiSongsRowBackup")}{backupLabel}</p>
    <form onSubmit={event => { event.preventDefault(); void send({ type: "ai-song-rename", id: song.id, title }); }}>
      <label>{t("aiSongsRowTrackTitle")}<input maxLength={80} value={title} disabled={pending} onInput={event => setTitle(event.currentTarget.value)} /></label><button disabled={pending || !title.trim() || title === song.title}>{t("aiSongsRowRename")}</button>
    </form>
    <div class="actions"><button disabled={pending} onClick={() => void send({ type: "ai-song-play", id: song.id })}>{t("dashboardPlay")}</button><button disabled={pending} onClick={() => void send({ type: "ai-song-add-library", id: song.id })}>{t("friendsAddTrack")}</button>{children}<button class="danger text" disabled={pending} onClick={async () => { if (await confirmDialog({ title: t("aiSongsRowDelete1", song.title), description: t("aiSongsRowTheAudioWillAlsoBeDeletedThisAction"), confirmLabel: t("friendsRemoveConfirmLabel"), danger: true })) void send({ type: "ai-song-delete", id: song.id }); }}>{t("dashboardDelete")}</button></div>
    {!song.source && <label class="toggle-row"><input type="checkbox" role="switch" checked={song.visibility === "friends"} disabled={pending || (!sharingAllowed && song.visibility !== "friends")} onChange={event => { const visibility = event.currentTarget.checked ? "friends" : "private"; event.currentTarget.checked = song.visibility === "friends"; void send({ type: "ai-song-visibility", id: song.id, visibility }); }} />{t("aiSongsRowShareWithFriends")}</label>}
    {!song.source && <>
      <label class="toggle-row"><input type="checkbox" role="switch" aria-describedby={`global-share-help-${song.id}`} checked={song.globalShare === true} disabled={!song.globalShare && (pending || !globalSharingAllowed || globalTooLarge)} onChange={async event => {
        const globalShare = event.currentTarget.checked;
        event.currentTarget.checked = song.globalShare === true;
        if (globalShare && !await confirmDialog({ title: t("aiSongsRowPublishToGLOBAL"), confirmLabel: t("aiSongsRowPublish"), sections: [
          { title: t("aiSongsRowRecipientsAndData"), items: [t("aiSongsRowTheTitleAndAudioAreSentToAnonymous")] },
          { title: t("aiSongsRowAfterPublishing"), items: [t("aiSongsRowRecipientsCanRecordOrSaveTheAudioTheir"), t("aiSongsRowPeopleWhoDownloadedTheSameAudioOrFriends")] },
        ] })) return;
        void send({ type: "ai-song-global-share", id: song.id, globalShare });
      }} />{t("aiSongsRowPublishToGLOBALAnonymous")}</label>
      <p id={`global-share-help-${song.id}`} class="description">{pending ? t("aiSongsRowYouCanChangePublicationSettingsAfterProcessingCompletes") : !globalSharingAllowed ? t("aiSongsRowEnableGLOBALSharingToUseThisFeature") : globalTooLarge ? t("aiSongsRowTracksLargerThan12MiBCannotBePublished") : t("aiSongsRowYouCanReviewWhatWillBeSentBefore")}</p>
    </>}
    <p class="description">{song.visibility === "friends" ? (sharingAllowed ? t("aiSongsRowShareWithVerifiedFriends") : t("aiSongsRowSharingIsPausedUntilYouConsentToSending")) : song.globalShare ? t("aiSongsRowSharingWithFriendsIsOff") : t("aiSongsRowOnlyYouCanListenToThisTrack")}{!song.source && t("aiSongsRowTurningOffSharingStopsFutureTransfersAndNotifies")}</p>
  </article>;
}
