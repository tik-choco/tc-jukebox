import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { useEffect, useState } from "preact/hooks";
import type { Track } from "../core/types";
import { playerTrackArtist } from "../shared/ai-songs";
import type { FriendState } from "../shared/friends";
import { displayNameOrDefault } from "../shared/storage";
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
  const displaySelfName = displayNameOrDefault(selfName);
  useEffect(() => {
    setMembers(previous => previous.filter(did => friends.friends.some(friend => friend.did === did)));
  }, [friends.friends]);
  return <div class="mixes-page">
    <div class="section-toolbar"><span>{mixes.length}{t("mixesFriendMixes")}</span>{!creating && <button class="filled" disabled={pending} aria-describedby={consentPending ? "mix-availability" : undefined} onClick={() => setCreating(true)}>{t("mixesNewMix")}</button>}</div>
    {consentPending && <p id="mix-availability" class="description">{t("mixesChooseHowToUseTheExtensionIn")}<a href="#welcome">{t("popupGettingStarted")}</a>{t("mixesFirst")}</p>}
    {creating && <form class="panel mix-form" onSubmit={async event => {
      event.preventDefault();
      if (members.length && await send({ type: "mix-create", members: ["self", ...members], count }, t("mixesMixCreated"))) setCreating(false);
    }}>
      <fieldset disabled={pending}>
        <legend>{t("mixesMembers")}</legend>
        <label class="check"><input type="checkbox" checked disabled />{displaySelfName}{t("mixesYou")}</label>
        {friends.friends.map(friend => <label class="check" key={friend.did}><input type="checkbox" checked={members.includes(friend.did)} onChange={event => {
          const checked = event.currentTarget.checked;
          setMembers(previous => checked ? [...previous, friend.did] : previous.filter(did => did !== friend.did));
        }} />{friend.name}<span class="description">{friends.libraries[friend.did]?.tracks.length ?? 0}{t("friendsTrackCountSuffix")}</span></label>)}
      </fieldset>
      {!friends.friends.length && <p class="description">{t("mixesAddFriendsToCreateMixesTogether")}</p>}
      <label>{t("mixesTrackCount")}<select value={count} disabled={pending} onChange={event => setCount(Number(event.currentTarget.value) as MixCount)}>{MIX_COUNTS.map(value => <option key={value} value={value}>{value}{t("friendsTrackCountSuffix")}</option>)}</select></label>
      <p id="mix-create-help" class="description">{t("mixesSelectAtLeastOneFriendIfAIIs")}</p>
      <div class="actions"><button class="filled" type="submit" disabled={pending || !members.length} aria-describedby="mix-create-help">{t("mixesCreate")}</button><button type="button" disabled={pending} onClick={() => setCreating(false)}>{t("commonCancel")}</button></div>
    </form>}
    <div class="mix-list">{mixes.map(mix => <MixCard key={mix.id} mix={mix} tracks={tracks[mix.id]?.tracks ?? {}} friends={friends} selfName={selfName} pending={pending} send={send} playlistAction={playlistAction} deleteMix={deleteMix} />)}</div>
    {!mixes.length && <p class="empty panel">{t("mixesCreateAMixFromYourTracksAndYour")}</p>}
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
  const displaySelfName = displayNameOrDefault(selfName);
  const memberNames = mix.members.map(did => did === "self" ? t("mixes1You", displaySelfName) : friends.friends.find(friend => friend.did === did)?.name ?? t("mixesRemovedMember"));
  return <article class="panel mix-card">
    <h2>{mix.name}</h2>
    {mix.description && <p class="description">{mix.description}</p>}
    <p class="description">{memberNames.join(t("dashboardReasonSeparator"))}</p>
    <p class="description">{mix.trackKeys.length}{t("mixesTracks")}{new Date(mix.createdAt).toLocaleDateString(localizedLanguage())}{mix.ai ? t("mixesAISelected") : ""}</p>
    {removed && <p class="mix-removed" role="status">{t("mixesIncludesRemovedMembers")}</p>}
    {renaming && <form class="mix-rename" onSubmit={async event => {
      event.preventDefault();
      if (name.trim() && await send({ type: "mix-rename", id: mix.id, name: name.trim() }, t("mixesMixRenamed"))) setRenaming(false);
    }}><label>{t("mixesMixName")}<input required maxLength={40} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label><button disabled={pending || !name.trim()}>{t("mixesSave")}</button><button type="button" disabled={pending} onClick={() => { setRenaming(false); setName(mix.name); }}>{t("commonCancel")}</button></form>}
    <div class="actions">
      <button class="filled" disabled={pending || !mix.trackKeys.length} aria-describedby={!mix.trackKeys.length ? playHelp : undefined} onClick={() => void send({ type: "play", source: `mix:${mix.id}` }, t("mixesMixPlaybackStarted"))}>{t("mixesPlayThisMix")}</button>
      <button disabled={pending} onClick={() => void send({ type: "playlist-save-mix", mixId: mix.id }, t("mixesSavedAsAPlaylist"))}>{t("mixesSaveAsPlaylist")}</button>
      <button disabled={pending} onClick={() => setRenaming(true)}>{t("mixesRename")}</button>
      <button disabled={pending || removed} aria-describedby={removed ? remakeHelp : undefined} onClick={() => void send({ type: "mix-remake", id: mix.id }, t("mixesMixRebuilt"))}>{t("mixesRebuild")}</button>
      <button class="danger text" disabled={pending} onClick={() => deleteMix(mix)}>{t("dashboardDelete")}</button>
    </div>
    {removed && <p id={remakeHelp} class="description">{t("mixesYouMustBeFriendsWithAllMembersTo")}</p>}
    {!mix.trackKeys.length && <p id={playHelp} class="description">{t("mixesAddEligibleTracksToPlayThisMix")}</p>}
    <details><summary>{t("mixesTrackList")}</summary><ol class="mix-tracks">{mix.trackKeys.map(key => <li key={key}>{tracks[key] ? <>{`${tracks[key].title} — ${playerTrackArtist(tracks[key])}`}{playlistAction?.(tracks[key])}</> : t("mixesTrackDetailsUnavailable")}</li>)}</ol></details>
  </article>;
}
