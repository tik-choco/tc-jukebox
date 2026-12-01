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
      setInputError("招待リンクを処理できませんでした。もう一度お試しください。");
    } finally {
      try { localStorage.removeItem(key); } catch { setInputError("招待リンクの一時データを消去できませんでした。"); }
    }
  };
  useEffect(() => {
    if (!state.friends.some(friend => friend.did === selected)) setSelected(state.friends[0]?.did ?? "");
  }, [state.friends, selected]);
  const friend = state.friends.find(item => item.did === selected);
  const library = state.libraries[selected];
  const tracks = [...(library?.tracks ?? [])].sort((a, b) => Number(b.liked) - Number(a.liked) || b.plays - a.plays || a.track.title.localeCompare(b.track.title, "ja"));
  const limit = state.friends.length >= 50;
  const cannotInvite = consentPending ? <>先に「<a href="#welcome">はじめに</a>」で利用方法を選んでください。</> : limit ? "フレンドは 50 人まで登録できます。" : "";

  return <div class="friends-page">
    {status === "error" && <p class="description" role="alert">フレンド機能を開始できませんでした。再試行中…</p>}
    <section class="panel friend-invitation" aria-labelledby="friend-invite-heading">
      <h2 id="friend-invite-heading">招待リンク</h2>
      <p class="description">リンクを相手に渡し、届いた申請を承認すると、お互いのプレイリストが見られます。1 つのリンクを 7 日間、複数人に使えます。</p>
      <button class="filled" disabled={pending || limit} aria-describedby={cannotInvite ? "friend-limit" : undefined} onClick={async () => {
        const reply = await send({ type: "friend-create-invite" });
        if (reply?.ok && reply.inviteId) {
          const key = friendInviteDisplayKey(reply.inviteId);
          try {
            const created = localStorage.getItem(key);
            localStorage.removeItem(key);
            setCreatedInvite(created ? { id: reply.inviteId, link: created } : undefined);
            setCopyStatus(created ? "" : "リンクを読み込めませんでした。もう一度作成してください。");
          } catch { setCopyStatus("リンクを読み込めませんでした。もう一度作成してください。"); }
        }
      }}>招待リンクを作成</button>
      {cannotInvite && <p class="description" id="friend-limit">{cannotInvite}</p>}
      {copyStatus && !createdInvite && <p class="description" role="status">{copyStatus}</p>}
      {createdInvite && <div class="friend-created-link">
        <label>作成した招待リンク<input readOnly value={createdInvite.link} onFocus={event => event.currentTarget.select()} /></label>
        <CopyInviteButton link={createdInvite.link} onStatus={setCopyStatus} />
        <p class="description" role="status">{copyStatus}</p>
      </div>}
      {state.invites.length > 0 && <ul class="friend-records">{state.invites.map(invite => <li key={invite.id}>
        <div><strong>{invite.name}</strong><p>期限 {new Date(invite.exp).toLocaleString("ja-JP")}{invite.exp <= Date.now() ? " ・ 期限切れ" : ""}</p></div>
        <button disabled={pending} onClick={async () => {
          const reply = await send({ type: "friend-revoke-invite", id: invite.id });
          if (reply?.ok) setCreatedInvite(current => current?.id === invite.id ? undefined : current);
        }}>無効にする</button>
      </li>)}</ul>}
    </section>

    <section class="panel friend-invitation" aria-labelledby="friend-paste-heading">
      <h2 id="friend-paste-heading">招待リンクを受け取ったら</h2>
      <form class="friend-paste-form" onSubmit={async event => {
        event.preventDefault();
        const revision = ++previewRevision.current;
        const submittedLink = link.trim();
        setPreview(undefined);
        const reply = await sendInvitation("friend-preview-invite", submittedLink);
        if (previewRevision.current === revision && reply?.ok && reply.invite) setPreview({ ...reply.invite, link: submittedLink, revision });
      }}>
        <label>招待リンクを貼り付け<input required value={link} onInput={event => { previewRevision.current++; setLink(event.currentTarget.value); setPreview(undefined); }} placeholder="tcjb://friend/v1/…" autoComplete="off" spellcheck={false} /></label>
        <button disabled={pending || !link.trim()} aria-describedby={consentPending ? "friend-limit" : !link.trim() ? "friend-link-help" : undefined} type="submit">相手を確認</button>
      </form>
      {!link.trim() && <p id="friend-link-help" class="description">招待リンクを入力すると相手を確認できます。</p>}
      {inputError && <p class="description" role="alert">{inputError}</p>}
      {preview && <div class="friend-confirm">
        <h2>{preview.name}</h2><p class="description">{shortDid(preview.did)}</p>
        <p class="description">相手が承認すると、お互いのプレイリストを共有します。</p>
        <div class="actions"><button class="filled" disabled={pending || limit} aria-describedby={cannotInvite ? "friend-limit" : undefined} onClick={async () => {
          if (previewRevision.current !== preview.revision) return;
          const reply = await sendInvitation("friend-request", preview.link);
          if (reply?.ok && previewRevision.current === preview.revision) { setPreview(undefined); setLink(""); }
        }}>この人にフレンド申請</button><button disabled={pending} onClick={() => setPreview(undefined)}>キャンセル</button></div>
      </div>}
      {state.outgoing.length > 0 && <ul class="friend-records">{state.outgoing.map(item => <li key={item.did}><div><strong>{item.name}</strong><p>{shortDid(item.did)} ・ {{ pending: "承認待ち", rejected: "申請が拒否されました", expired: "招待の期限が切れました", failed: "申請に失敗しました" }[item.status]}</p></div></li>)}</ul>}
    </section>

    {state.pending.length > 0 && <section class="panel friend-invitation" aria-labelledby="friend-pending-heading">
      <h2 id="friend-pending-heading">承認待ち</h2>
      <ul class="friend-records">{state.pending.map(request => <li key={request.id}>
        <div><strong>{request.name}</strong><p>{shortDid(request.did)}</p><p>受信 {new Date(request.receivedAt).toLocaleString("ja-JP")}</p></div>
        <div class="actions"><button class="filled" disabled={pending || limit} aria-describedby={cannotInvite ? "friend-limit" : undefined} onClick={() => void send({ type: "friend-approve", id: request.id })}>承認</button><button disabled={pending} onClick={() => void send({ type: "friend-reject", id: request.id })}>拒否</button></div>
      </li>)}</ul>
    </section>}

    <section aria-labelledby="friends-heading">
      <div class="section-toolbar"><h2 id="friends-heading">フレンド <Odometer value={state.friends.length} /> / 50 人</h2></div>
      <p class="description">低評価の曲と「フレンドにも見せない」にした曲は共有されません。共有されるのは曲情報・いいね・再生回数です。フレンドは共通の接続 ID から GLOBAL の匿名プロフィールを照合できます。</p>
      <div class="friend-list">{state.friends.map(item => <article class={`panel friend-row${selected === item.did ? " selected" : ""}`} key={item.did}>
        <button class="friend-select" aria-pressed={selected === item.did} onClick={() => setSelected(item.did)}><strong>{item.name}</strong><span>{item.online ? "オンライン" : "オフライン"} ・ <Odometer value={state.libraries[item.did]?.tracks.length ?? 0} suffix=" 曲" /></span><span>{shortDid(item.did)}</span></button>
        <button class="danger text" disabled={pending} onClick={async () => { if (await confirmDialog({ title: `「${item.name}」さんをフレンドから削除しますか`, confirmLabel: "削除する", danger: true })) void send({ type: "friend-remove", did: item.did }); }}>削除</button>
      </article>)}</div>
      {!state.friends.length && <p class="empty panel">招待リンクを渡すか、受け取ったリンクを貼り付けてフレンドを登録できます。</p>}
    </section>

    {friend && <section aria-labelledby="friend-library-heading">
      <div class="section-toolbar"><h2 id="friend-library-heading">{friend.name} さんのプレイリスト</h2><span><Odometer value={tracks.length} suffix=" 曲" /> ・ いいね順</span></div>
      {library && <p class="description">最終取得 {new Date(library.receivedAt).toLocaleString("ja-JP")}{friend.online ? "" : " ・ オフライン中は最後に取得した内容を表示しています。"}</p>}
      <div class="track-list friend-library">{tracks.map(item => <div key={item.track.id}>{renderTrack(item.track, <>
        <p class="description">{item.liked && <><Icon icon={Heart} filled />{" いいね ・ "}</>}再生 <Odometer value={item.plays} suffix=" 回" /></p>
        <div class="actions"><button disabled={pending} onClick={() => addTrack(item.track)}>ライブラリに追加</button><button disabled={pending} onClick={() => void send({ type: "friend-play", did: friend.did, trackId: item.track.id })}>再生</button></div>
      </>)}</div>)}</div>
      {!tracks.length && <p class="empty panel">{library ? "共有されている曲はありません。" : "プレイリストは接続・認証後に取得します。"}</p>}
    </section>}
    {state.removed.length > 0 && <section class="panel friend-invitation"><h2>解除のお知らせ</h2><ul class="friend-records">{state.removed.map(item => <li key={item.did}><div><strong>{item.name} さんからフレンドを解除されました。</strong><p>{new Date(item.at).toLocaleString("ja-JP")}</p></div></li>)}</ul></section>}
  </div>;
}

function CopyInviteButton({ link, onStatus }: { link: string; onStatus: (text: string) => void }) {
  const feedback = useCopyFeedback();
  return <button class="icon-label motion-press" onClick={() => void navigator.clipboard.writeText(link).then(() => {
    feedback.show();
    onStatus("コピーしました。");
  }, () => {
    feedback.reset();
    onStatus("リンクを選択してコピーしてください。");
  })}><MotionIcon icon={feedback.icon} />リンクをコピー</button>;
}
