import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { Heart } from "lucide";
import { Icon } from "../shared/icons";
import { MotionIcon, useCopyFeedback } from "../shared/motion-icon";
import { Odometer } from "../shared/odometer";
import { confirmDialog } from "../shared/confirm-dialog";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Track } from "../core/types";
import type { DashboardRequest, FriendStatus } from "../shared/messages";
import type { FriendReply, FriendState } from "../shared/friends";
import { friendInviteDisplayKey, friendInviteInputKey } from "../shared/friends";

type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
type Command = WithoutTarget<DashboardRequest>;

export function shortDid(did: string): string { return `${did.slice(0, 18)}…${did.slice(-8)}`; }

export function FriendsPanel({ state, status, pending, consentPending, send, addTrack, renderTrack }: {
  state: FriendState;
  status?: FriendStatus;
  pending: boolean;
  consentPending?: boolean;
  send: (command: Command) => Promise<FriendReply | undefined>;
  addTrack: (track: Track) => void;
  renderTrack: (track: Track, children: preact.ComponentChildren) => preact.ComponentChildren;
}) {
  const [link, setLink] = useState("");
  const [createdInvite, setCreatedInvite] = useState<{ id: string; link: string }>();
  const [preview, setPreview] = useState<{ did: string; name: string; exp: number; link: string; revision: number }>();
  const previewRevision = useRef(0);
  const [selected, setSelected] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [inputError, setInputError] = useState("");
  const sendInvitation = async (type: "friend-preview-invite" | "friend-request", inviteLink: string) => {
    const inputId = crypto.randomUUID();
    const key = friendInviteInputKey(inputId);
    setInputError("");
    try {
      localStorage.setItem(key, inviteLink);
      return await send({ type, inputId });
    } catch {
      setInputError(t("friendsInviteProcessError"));
    } finally {
      try { localStorage.removeItem(key); } catch { setInputError(t("friendsInviteCleanupError")); }
    }
  };
  useEffect(() => {
    if (!state.friends.some(friend => friend.did === selected)) setSelected(state.friends[0]?.did ?? "");
  }, [state.friends, selected]);
  const friend = state.friends.find(item => item.did === selected);
  const library = state.libraries[selected];
  const language = localizedLanguage();
  const tracks = [...(library?.tracks ?? [])].sort((a, b) => Number(b.liked) - Number(a.liked) || b.plays - a.plays || a.track.title.localeCompare(b.track.title, language));
  const limit = state.friends.length >= 50;
  const [setupBefore, setupAfter] = t("friendsSetupHelp").split("$1");
  const cannotInvite = consentPending ? <>{setupBefore}<a href="#welcome">{t("onboardingWelcome")}</a>{setupAfter}</> : limit ? t("friendsLimit") : "";

  const [playsPrefix, playsSuffix] = t("friendsPlays").split("$1");
  const [countPrefix, countSuffix] = t("friendsCount").split("$1");

  return <div class="friends-page">
    {(status === "error" || status === "unavailable") && <p class="description" role="alert">
      {t(status === "error" ? "friendsRetrying" : "friendsConnectionUnavailable")}
    </p>}
    <section class="panel friend-invitation" aria-labelledby="friend-invite-heading">
      <h2 id="friend-invite-heading">{t("friendsInviteHeading")}</h2>
      <p class="description">{t("friendsInviteDescription")}</p>
      <button class="filled" disabled={pending || limit} aria-describedby={cannotInvite ? "friend-limit" : undefined} onClick={async () => {
        const reply = await send({ type: "friend-create-invite" });
        if (reply?.ok && reply.inviteId) {
          const key = friendInviteDisplayKey(reply.inviteId);
          try {
            const created = localStorage.getItem(key);
            localStorage.removeItem(key);
            setCreatedInvite(created ? { id: reply.inviteId, link: created } : undefined);
            setCopyStatus(created ? "" : t("friendsInviteReadError"));
          } catch { setCopyStatus(t("friendsInviteReadError")); }
        }
      }}>{t("friendsCreateInvite")}</button>
      {cannotInvite && <p class="description" id="friend-limit">{cannotInvite}</p>}
      {copyStatus && !createdInvite && <p class="description" role="status">{copyStatus}</p>}
      {createdInvite && <div class="friend-created-link">
        <label>{t("friendsCreatedInvite")}<input readOnly value={createdInvite.link} onFocus={event => event.currentTarget.select()} /></label>
        <CopyInviteButton link={createdInvite.link} onStatus={setCopyStatus} />
        <p class="description" role="status">{copyStatus}</p>
      </div>}
      {state.invites.length > 0 && <ul class="friend-records">{state.invites.map(invite => <li key={invite.id}>
        <div><strong>{invite.name}</strong><p>{t("friendsInviteExpires").replace("$1", new Date(invite.exp).toLocaleString(localizedLanguage()))}{invite.exp <= Date.now() ? t("friends1", t("friendsInviteExpired")) : ""}</p></div>
        <button disabled={pending} onClick={async () => {
          const reply = await send({ type: "friend-revoke-invite", id: invite.id });
          if (reply?.ok) setCreatedInvite(current => current?.id === invite.id ? undefined : current);
        }}>{t("friendsRevokeInvite")}</button>
      </li>)}</ul>}
    </section>

    <section class="panel friend-invitation" aria-labelledby="friend-paste-heading">
      <h2 id="friend-paste-heading">{t("friendsPasteHeading")}</h2>
      <form class="friend-paste-form" onSubmit={async event => {
        event.preventDefault();
        const revision = ++previewRevision.current;
        const submittedLink = link.trim();
        setPreview(undefined);
        const reply = await sendInvitation("friend-preview-invite", submittedLink);
        if (previewRevision.current === revision && reply?.ok && reply.invite) setPreview({ ...reply.invite, link: submittedLink, revision });
      }}>
        <label>{t("friendsPasteInvite")}<input required value={link} onInput={event => { previewRevision.current++; setLink(event.currentTarget.value); setPreview(undefined); }} placeholder="tcjb://friend/v1/…" autoComplete="off" spellcheck={false} /></label>
        <button disabled={pending || !link.trim()} aria-describedby={consentPending ? "friend-limit" : !link.trim() ? "friend-link-help" : undefined} type="submit">{t("friendsPreviewInvite")}</button>
      </form>
      {!link.trim() && <p id="friend-link-help" class="description">{t("friendsPasteHelp")}</p>}
      {inputError && <p class="description" role="alert">{inputError}</p>}
      {preview && <div class="friend-confirm">
        <h2>{preview.name}</h2><p class="description">{shortDid(preview.did)}</p>
        <p class="description">{t("friendsRequestHelp")}</p>
        <div class="actions"><button class="filled" disabled={pending || limit} aria-describedby={cannotInvite ? "friend-limit" : undefined} onClick={async () => {
          if (previewRevision.current !== preview.revision) return;
          const reply = await sendInvitation("friend-request", preview.link);
          if (reply?.ok && previewRevision.current === preview.revision) { setPreview(undefined); setLink(""); }
        }}>{t("friendsSendRequest")}</button><button disabled={pending} onClick={() => setPreview(undefined)}>{t("commonCancel")}</button></div>
      </div>}
      {state.outgoing.length > 0 && <ul class="friend-records">{state.outgoing.map(item => <li key={item.did}><div><strong>{item.name}</strong><p>{shortDid(item.did)}{t("dashboardReasonSeparator")}{{ pending: t("friendsPending"), rejected: t("friendsRequestRejected"), expired: t("friendsRequestExpired"), failed: t("friendsRequestFailed") }[item.status]}</p></div></li>)}</ul>}
    </section>

    {state.pending.length > 0 && <section class="panel friend-invitation" aria-labelledby="friend-pending-heading">
      <h2 id="friend-pending-heading">{t("friendsPending")}</h2>
      <ul class="friend-records">{state.pending.map(request => <li key={request.id}>
        <div><strong>{request.name}</strong><p>{shortDid(request.did)}</p><p>{t("friendsRequestReceived").replace("$1", new Date(request.receivedAt).toLocaleString(localizedLanguage()))}</p></div>
        <div class="actions"><button class="filled" disabled={pending || limit} aria-describedby={cannotInvite ? "friend-limit" : undefined} onClick={() => void send({ type: "friend-approve", id: request.id })}>{t("friendsApprove")}</button><button disabled={pending} onClick={() => void send({ type: "friend-reject", id: request.id })}>{t("friendsReject")}</button></div>
      </li>)}</ul>
    </section>}

    <section aria-labelledby="friends-heading">
      <div class="section-toolbar"><h2 id="friends-heading">{countPrefix}<Odometer value={state.friends.length} />{countSuffix}</h2></div>
      <p class="description">{t("friendsSharingDescription")}</p>
      <div class="friend-list">{state.friends.map(item => <article class={`panel friend-row${selected === item.did ? " selected" : ""}`} key={item.did}>
        <button class="friend-select" aria-pressed={selected === item.did} onClick={() => setSelected(item.did)}><strong>{item.name}</strong><span>{item.online ? t("dashboardOnline") : t("dashboardOffline")}{t("dashboardReasonSeparator")}<Odometer value={state.libraries[item.did]?.tracks.length ?? 0} suffix={t("friendsTrackCountSuffix")} /></span><span>{shortDid(item.did)}</span></button>
        <button class="danger text" disabled={pending} onClick={async () => { if (await confirmDialog({ title: t("friendsRemoveConfirm").replace("$1", () => item.name), confirmLabel: t("friendsRemoveConfirmLabel"), danger: true })) void send({ type: "friend-remove", did: item.did }); }}>{t("dashboardDelete")}</button>
      </article>)}</div>
      {!state.friends.length && <p class="empty panel">{t("friendsEmpty")}</p>}
    </section>

    {friend && <section aria-labelledby="friend-library-heading">
      <div class="section-toolbar"><h2 id="friend-library-heading">{t("friendsPlaylistHeading").replace("$1", () => friend.name)}</h2><span><Odometer value={tracks.length} suffix={t("friendsTrackCountSuffix")} />{t("dashboardReasonSeparator")}{t("friendsLikesOrder")}</span></div>
      {library && <p class="description">{t("friendsPlaylistUpdated").replace("$1", new Date(library.receivedAt).toLocaleString(localizedLanguage()))}{friend.online ? "" : t("friends1", t("friendsPlaylistOffline"))}</p>}
      <div class="track-list friend-library">{tracks.map(item => <div key={item.track.id}>{renderTrack(item.track, <>
        <p class="description">{item.liked && <><Icon icon={Heart} filled />{t("friends12", t("friendsLiked"))}</>}{playsPrefix}<Odometer value={item.plays} suffix={playsSuffix} /></p>
        <div class="actions"><button disabled={pending} onClick={() => addTrack(item.track)}>{t("friendsAddTrack")}</button><button disabled={pending} onClick={() => void send({ type: "friend-play", did: friend.did, trackId: item.track.id })}>{t("dashboardPlay")}</button></div>
      </>)}</div>)}</div>
      {!tracks.length && <p class="empty panel">{library ? t("friendsPlaylistEmpty") : t("friendsPlaylistWaiting")}</p>}
    </section>}
    {state.removed.length > 0 && <section class="panel friend-invitation"><h2>{t("friendsRemovalHeading")}</h2><ul class="friend-records">{state.removed.map(item => <li key={item.did}><div><strong>{t("friendsRemovedBy").replace("$1", () => item.name)}</strong><p>{new Date(item.at).toLocaleString(localizedLanguage())}</p></div></li>)}</ul></section>}
  </div>;
}

function CopyInviteButton({ link, onStatus }: { link: string; onStatus: (text: string) => void }) {
  const feedback = useCopyFeedback();
  return <button class="icon-label motion-press" onClick={() => void navigator.clipboard.writeText(link).then(() => {
    feedback.show();
    onStatus(t("friendsCopied"));
  }, () => {
    feedback.reset();
    onStatus(t("friendsCopyFallback"));
  })}><MotionIcon icon={feedback.icon} />{t("friendsCopyInvite")}</button>;
}
