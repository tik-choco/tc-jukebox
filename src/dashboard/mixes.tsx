import { useEffect, useState } from "preact/hooks";
import type { Track } from "../core/types";
import type { FriendState } from "../shared/friends";
import type { DashboardRequest } from "../shared/messages";
import type { Mix, MixCount, MixTrackSnapshots } from "../shared/mixes";
import { hasRemovedMixMembers, MIX_COUNTS } from "../shared/mixes";

type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
type Send = (message: WithoutTarget<DashboardRequest>, success?: string) => Promise<boolean>;

export function MixesPanel({ mixes, tracks, friends, selfName, pending, consentPending, send, playlistAction, deleteMix }: {
  mixes: Mix[];
  deleteMix: (mix: Mix) => void;
  tracks: MixTrackSnapshots;
  friends: FriendState;
  selfName: string;
  pending: boolean;
  consentPending?: boolean;
  send: Send;
  playlistAction?: (track: Track) => preact.ComponentChildren;
}) {
  const [creating, setCreating] = useState(false);
  const [members, setMembers] = useState<string[]>([]);
  const [count, setCount] = useState<MixCount>(30);
  useEffect(() => {
    setMembers(previous => previous.filter(did => friends.friends.some(friend => friend.did === did)));
  }, [friends.friends]);
  return <div class="mixes-page">
    <div class="section-toolbar"><span>{mixes.length} 件のフレンドミックス</span>{!creating && <button class="filled" disabled={pending} aria-describedby={consentPending ? "mix-availability" : undefined} onClick={() => setCreating(true)}>新しいミックス</button>}</div>
    {consentPending && <p id="mix-availability" class="description">先に「<a href="#welcome">はじめに</a>」で利用方法を選んでください。</p>}
    {creating && <form class="panel mix-form" onSubmit={async event => {
      event.preventDefault();
      if (members.length && await send({ type: "mix-create", members: ["self", ...members], count }, "ミックスを作成しました。")) setCreating(false);
    }}>
      <fieldset disabled={pending}>
        <legend>メンバー</legend>
        <label class="check"><input type="checkbox" checked disabled />{selfName}（自分）</label>
        {friends.friends.map(friend => <label class="check" key={friend.did}><input type="checkbox" checked={members.includes(friend.did)} onChange={event => {
          const checked = event.currentTarget.checked;
          setMembers(previous => checked ? [...previous, friend.did] : previous.filter(did => did !== friend.did));
        }} />{friend.name}<span class="description">{friends.libraries[friend.did]?.tracks.length ?? 0} 曲</span></label>)}
      </fieldset>
      {!friends.friends.length && <p class="description">フレンドを登録すると、一緒にミックスを作れます。</p>}
      <label>曲数<select value={count} disabled={pending} onChange={event => setCount(Number(event.currentTarget.value) as MixCount)}>{MIX_COUNTS.map(value => <option key={value} value={value}>{value} 曲</option>)}</select></label>
      <p id="mix-create-help" class="description">フレンドを 1 人以上選んでください。AI が有効な場合は選曲に利用します。ミックスはこの端末に保存されます。</p>
      <div class="actions"><button class="filled" type="submit" disabled={pending || !members.length} aria-describedby="mix-create-help">作成</button><button type="button" disabled={pending} onClick={() => setCreating(false)}>キャンセル</button></div>
    </form>}
    <div class="mix-list">{mixes.map(mix => <MixCard key={mix.id} mix={mix} tracks={tracks[mix.id]?.tracks ?? {}} friends={friends} selfName={selfName} pending={pending} send={send} playlistAction={playlistAction} deleteMix={deleteMix} />)}</div>
    {!mixes.length && <p class="empty panel">自分とフレンドの曲から、お互いの好みに合うミックスを作れます。</p>}
  </div>;
}

function MixCard({ mix, tracks, friends, selfName, pending, send, playlistAction, deleteMix }: {
  mix: Mix;
  deleteMix: (mix: Mix) => void;
  tracks: Record<string, Track>;
  friends: FriendState;
  selfName: string;
  pending: boolean;
  send: Send;
  playlistAction?: (track: Track) => preact.ComponentChildren;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(mix.name);
  useEffect(() => setName(mix.name), [mix.name]);
  const removed = hasRemovedMixMembers(mix, friends.friends);
  const remakeHelp = `mix-remake-help-${mix.id}`;
  const playHelp = `mix-play-help-${mix.id}`;
  const memberNames = mix.members.map(did => did === "self" ? `${selfName}（自分）` : friends.friends.find(friend => friend.did === did)?.name ?? "解除されたメンバー");
  return <article class="panel mix-card">
    <h2>{mix.name}</h2>
    {mix.description && <p class="description">{mix.description}</p>}
    <p class="description">{memberNames.join(" ・ ")}</p>
    <p class="description">{mix.trackKeys.length} 曲 ・ {new Date(mix.createdAt).toLocaleDateString("ja-JP")}{mix.ai ? " ・ AI 選曲" : ""}</p>
    {removed && <p class="mix-removed" role="status">解除されたメンバーを含む</p>}
    {renaming && <form class="mix-rename" onSubmit={async event => {
      event.preventDefault();
      if (name.trim() && await send({ type: "mix-rename", id: mix.id, name: name.trim() }, "ミックス名を変更しました。")) setRenaming(false);
    }}><label>ミックス名<input required maxLength={40} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label><button disabled={pending || !name.trim()}>保存</button><button type="button" disabled={pending} onClick={() => { setRenaming(false); setName(mix.name); }}>キャンセル</button></form>}
    <div class="actions">
      <button class="filled" disabled={pending || !mix.trackKeys.length} aria-describedby={!mix.trackKeys.length ? playHelp : undefined} onClick={() => void send({ type: "play", source: `mix:${mix.id}` }, "ミックスの再生を開始しました。")}>このミックスを再生</button>
      <button disabled={pending} onClick={() => void send({ type: "playlist-save-mix", mixId: mix.id }, "プレイリストとして保存しました。")}>プレイリストとして保存</button>
      <button disabled={pending} onClick={() => setRenaming(true)}>名前変更</button>
      <button disabled={pending || removed} aria-describedby={removed ? remakeHelp : undefined} onClick={() => void send({ type: "mix-remake", id: mix.id }, "ミックスを作り直しました。")}>作り直し</button>
      <button class="danger text" disabled={pending} onClick={() => deleteMix(mix)}>削除</button>
    </div>
    {removed && <p id={remakeHelp} class="description">作り直しには全メンバーとのフレンド関係が必要です。</p>}
    {!mix.trackKeys.length && <p id={playHelp} class="description">候補曲があるとミックスを再生できます。</p>}
    <details><summary>曲リスト</summary><ol class="mix-tracks">{mix.trackKeys.map(key => <li key={key}>{tracks[key] ? <>{`${tracks[key].title} — ${tracks[key].artist}`}{playlistAction?.(tracks[key])}</> : "曲情報を取得できません"}</li>)}</ol></details>
  </article>;
}
