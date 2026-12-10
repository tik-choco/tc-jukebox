import { useEffect, useState } from "preact/hooks";
import { LISTEN_INVITE_LIFETIME_MS } from "../shared/friends";
import type { FriendReply, FriendState } from "../shared/friends";
import { LISTEN_INVITE_DISPLAY_KEY, LISTEN_STORAGE_KEY, listenInviteInputKey } from "../shared/listen";
import type { ListenDashboardRequest, ListenView } from "../shared/listen";
import { localizedMessage as t } from "../shared/localized-message";
import { MotionIcon, useCopyFeedback } from "../shared/motion-icon";
import { shortDid } from "./friends";

const statusKeys = {
  connecting: "listenStatusConnecting", waiting: "listenStatusWaiting", synced: "listenStatusSynced",
  error: "listenStatusError", closed: "listenStatusClosed",
} as const;

export function useListenView(): ListenView | undefined {
  const [view, setView] = useState<ListenView>();
  useEffect(() => {
    let active = true;
    let changed = false;
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "session" || !changes[LISTEN_STORAGE_KEY]) return;
      changed = true;
      setView(changes[LISTEN_STORAGE_KEY].newValue as ListenView | undefined ?? undefined);
    };
    chrome.storage.onChanged.addListener(listener);
    void chrome.storage.session?.get(LISTEN_STORAGE_KEY).then(stored => {
      if (active && !changed) setView(stored[LISTEN_STORAGE_KEY] as ListenView | undefined ?? undefined);
    }, () => {});
    return () => { active = false; chrome.storage.onChanged.removeListener(listener); };
  }, []);
  return view;
}

type ListenSend = (command: ListenDashboardRequest) => Promise<FriendReply | undefined>;

/** Invites from friends, shown on every dashboard page. */
export function ListenInvites({ state, pending, send }: { state: FriendState; pending: boolean; send: ListenSend }) {
  return <>{state.listenInvites?.map(({ did, receivedAt }) => {
    const friend = state.friends.find(item => item.did === did);
    return friend && Date.now() - receivedAt < LISTEN_INVITE_LIFETIME_MS && <div class="notice panel" role="status" key={did}>
      <p>{t("listenInvitedBy", friend.name)}</p>
      <button type="button" class="filled" disabled={pending} onClick={() => void send({ type: "listen-accept", did })}>{t("listenJoin")}</button>
      <button type="button" class="text" disabled={pending} onClick={() => void send({ type: "listen-dismiss", did })}>{t("listenDismiss")}</button>
    </div>;
  })}</>;
}

export function ListenPanel({ friends, pending, send }: {
  friends: FriendState["friends"];
  pending: boolean;
  send: ListenSend;
}) {
  const view = useListenView();
  const [link, setLink] = useState("");
  const [inputError, setInputError] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [inviteStatus, setInviteStatus] = useState("");
  const feedback = useCopyFeedback();
  const joined = view !== undefined && view.status !== "closed";
  const invite = view?.role === "host" ? localStorage.getItem(LISTEN_INVITE_DISPLAY_KEY) : null;
  useEffect(() => { setCopyStatus(""); setInviteStatus(""); feedback.reset(); }, [invite]);
  const invitable = view?.role === "host" ? friends.filter(friend => friend.online && !view.members.includes(friend.did)) : [];

  async function inviteFriend({ did, name }: FriendState["friends"][number]) {
    setInviteStatus("");
    if ((await send({ type: "listen-invite", did }))?.ok) setInviteStatus(t("listenInviteSent", name));
  }

  async function join() {
    const inputId = crypto.randomUUID();
    const key = listenInviteInputKey(inputId);
    setInputError(false);
    try {
      localStorage.setItem(key, link.trim());
      if ((await send({ type: "listen-join", inputId }))?.ok) setLink("");
    } catch {
      setInputError(true);
    } finally {
      localStorage.removeItem(key);
    }
  }

  const person = (did: string) => <li key={did}><div>
    <strong>{friends.find(friend => friend.did === did)?.name ?? shortDid(did)}</strong>
    <p>{[did === view!.hostDid && t("listenHost"), did === view!.selfDid && t("listenSelf")].filter(Boolean).join(t("dashboardReasonSeparator"))}</p>
  </div></li>;

  return <section class="panel friend-invitation listen-panel" aria-labelledby="listen-heading">
    <h2 id="listen-heading">{t("listenHeading")}</h2>
    <p class="description">{t("listenDescription")}</p>
    {view && <p role="status">{view.role === "host" && view.status === "synced" ? t("listenStatusHosting") : t(statusKeys[view.status])}</p>}
    {joined ? <>
      {invite && <div class="friend-created-link">
        <label>{t("friendsCreatedInvite")}<input readOnly value={invite} onFocus={event => event.currentTarget.select()} /></label>
        <button type="button" class="icon-label motion-press" onClick={() => void navigator.clipboard.writeText(invite).then(() => {
          feedback.show();
          setCopyStatus(t("friendsCopied"));
        }, () => { feedback.reset(); setCopyStatus(t("friendsCopyFallback")); })}><MotionIcon icon={feedback.icon} />{t("friendsCopyInvite")}</button>
        {copyStatus && <p class="description" role="status">{copyStatus}</p>}
      </div>}
      <ul class="friend-records" aria-label={t("listenParticipants")}>{[view.hostDid, ...view.members].map(person)}</ul>
      {view.role === "host" ? <>
        {invitable.length > 0 && <ul class="friend-records" aria-label={t("listenInviteFriends")}>{invitable.map(friend => <li key={friend.did}>
          <div><strong>{friend.name}</strong></div>
          <button type="button" disabled={pending} aria-label={t("listenInviteFriend", friend.name)} onClick={() => void inviteFriend(friend)}>{t("listenInvite")}</button>
        </li>)}</ul>}
        {inviteStatus && <p class="description" role="status">{inviteStatus}</p>}
        <label class="toggle-row"><input type="checkbox" role="switch" checked={view.guestControl === true} disabled={pending} onChange={event => {
          const allowed = event.currentTarget.checked;
          event.currentTarget.checked = view.guestControl === true;
          void send({ type: "listen-guest-control", allowed });
        }} />{t("listenGuestControl")}</label>
      </> : view.guestControl && <p class="description">{t("listenGuestControlOn")}</p>}
      <div class="actions">
        <button type="button" disabled={pending} onClick={() => void send({ type: "listen-leave" })}>{t("listenLeave")}</button>
        {view.role === "host" && <button type="button" class="danger text" disabled={pending} onClick={() => void send({ type: "listen-end" })}>{t("listenEnd")}</button>}
      </div>
      {view.role === "host" && <p class="description">{t("listenLeaveHelp")}</p>}
    </> : <>
      <button type="button" class="filled" disabled={pending} onClick={() => void send({ type: "listen-create" })}>{t("listenCreate")}</button>
      <form class="listen-join-form"onSubmit={event => { event.preventDefault(); void join(); }}>
        <label>{t("friendsPasteInvite")}<input required value={link} onInput={event => setLink(event.currentTarget.value)} placeholder="tcjb://listen/v1/…" autoComplete="off" spellcheck={false} /></label>
        <button type="submit" disabled={pending || !link.trim()}>{t("listenJoin")}</button>
      </form>
      {inputError && <p class="description" role="alert">{t("friendsInviteProcessError")}</p>}
    </>}
  </section>;
}
