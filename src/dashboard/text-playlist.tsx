import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Track } from "../core/types";
import { playerTrackArtist } from "../shared/ai-songs";
import { resolveAiTarget } from "../shared/ai-config";
import type { AiTarget } from "../shared/ai-config";
import { aiTarget, confirmAiUse, hasAiConsent } from "../shared/ai-consent";
import { formatAppError } from "../shared/app-error";
import { confirmDialog } from "../shared/confirm-dialog";
import { currentConsent } from "../shared/consent";
import { localizedMessage as t } from "../shared/localized-message";
import type { AiSettingsUpdateResult, DashboardResult, TextPlaylistProposalResult, TextPlaylistSaveResult } from "../shared/messages";
import type { LocalData } from "../shared/storage";
import {
  cleanTextPlaylistInput, selectTextPlaylistCandidates, TEXT_PLAYLIST_DEFAULT_COUNT, TEXT_PLAYLIST_INPUT_MAX,
  TEXT_PLAYLIST_MAX_COUNT, TEXT_PLAYLIST_PORT_PREFIX,
} from "../shared/text-playlist";
import type { TextPlaylistCandidateSet } from "../shared/text-playlist";
import { requestAiOrigin } from "./ai-settings-store";

export type TextPlaylistData = Pick<LocalData, "settings" | "consent" | "aiConsent" | "aiSongs" | "library">;

const COUNT_OPTIONS = [10, 20, 30, 40, TEXT_PLAYLIST_MAX_COUNT];
type Failure = Extract<DashboardResult, { ok: false }>;

/** Code points, the same unit the background uses to cut the request. `maxlength` would count UTF-16 units. */
const codePoints = (value: string) => Array.from(value).length;
const trackCount = (count: number) => t(count === 1 ? "textPlaylistTrackCountOne" : "textPlaylistTrackCount", count);

/** Whether the entry button can open the creator, and the reason shown when it cannot. */
export function textPlaylistBlockedReason(data: TextPlaylistData): string | undefined {
  if (!data.library.length) return t("textPlaylistEmptyLibrary");
  const target = resolveAiTarget(data.settings, "playlist");
  if (!selectTextPlaylistCandidates(data.library, "", target?.mode ?? "http", data.aiSongs).sentCount) return t("textPlaylistNoCandidates");
}

/** The entry card next to the mood presets on the playlists page. */
export function TextPlaylistEntry({ data, pending, open }: { data: TextPlaylistData; pending: boolean; open: () => void }) {
  const id = useId();
  const blocked = useMemo(() => textPlaylistBlockedReason(data), [data.library, data.aiSongs, data.settings]);
  return <section class="text-playlist-entry" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>{t("textPlaylistHeading")}</h2>
    <p class="description">{t("textPlaylistIntro")}</p>
    <div class="actions"><button class="tonal" type="button" disabled={pending || !!blocked} aria-describedby={blocked ? `${id}-reason` : undefined}
      onClick={open}>{t("textPlaylistOpen")}</button></div>
    {blocked && <p class="description" id={`${id}-reason`}>{blocked}</p>}
  </section>;
}

function excludedItems(set: TextPlaylistCandidateSet): string[] {
  const { excluded } = set;
  const items = [
    [excluded.disliked, "textPlaylistExcludedDisliked"], [excluded.friendHidden, "textPlaylistExcludedFriendHidden"],
    [excluded.aiSongFromFriend, "textPlaylistExcludedAiFromFriend"], [excluded.aiSongUnverified, "textPlaylistExcludedAiUnverified"],
    [excluded.duplicate, "textPlaylistExcludedDuplicate"], [excluded.overLimit, "textPlaylistExcludedOverLimit"],
  ] as const;
  const shown = items.filter(([count]) => count > 0).map(([count, key]) => t(key, count));
  return shown.length ? shown : [t("textPlaylistExcludedNone")];
}

/** The review screen shown before every send. Built from text nodes only. */
export function confirmTextPlaylistSend(target: AiTarget, input: string, set: TextPlaylistCandidateSet): Promise<boolean> {
  const destination = target.mode === "room" ? t("aiSongsAINetworkRoom1", target.roomId) : target.baseUrl;
  const sent = [t("textPlaylistItemRequest"), input, t(set.libraryCount === 1 ? "textPlaylistItemTracksOne" : "textPlaylistItemTracks", set.libraryCount, set.sentCount)];
  if (target.mode === "http" && target.apiKey) sent.push(t("aiConsentTheAPIKeyIsAlsoSentForAuthentication"));
  return confirmDialog({ title: t("textPlaylistConfirmTitle"), description: t("aiSongsChargesMayApply"), confirmLabel: t("textPlaylistConfirmSend"), sections: [
    { title: t("aiSongsRecipient"), items: [destination, t("aiSongsModel1", target.model || t("aiConsentChosenByTheProvider"))] },
    { title: t("aiSongsDataToSend"), items: sent },
    { title: t("textPlaylistNotSent"), items: [t("textPlaylistNotSentItems")] },
    { title: t("textPlaylistExcluded"), items: excludedItems(set) },
    { title: t("aiSongsPurpose"), items: [t("textPlaylistPurpose")] },
  ] });
}

interface Proposal { name: string; description: string; tracks: Track[] }

/**
 * Text-to-playlist: input, consent, review before every send, then an editable proposal.
 * The request text stays in this component's memory only and is never written to storage.
 */
export function TextPlaylistCreator({ data, close, onSettings, onSaved }: {
  data: TextPlaylistData;
  close: () => void;
  onSettings: () => void;
  onSaved: (message: string, id: string) => void;
}) {
  const id = useId();
  const target = resolveAiTarget(data.settings, "playlist");
  const consented = currentConsent(data.consent) !== undefined;
  const [input, setInput] = useState("");
  const [count, setCount] = useState(TEXT_PLAYLIST_DEFAULT_COUNT);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [proposal, setProposal] = useState<Proposal>();
  const [proposalVersion, setProposalVersion] = useState(0);
  const [message, setMessage] = useState<{ text: string; error?: boolean; settings?: boolean }>();
  const busy = useRef(false);
  const active = useRef<string>();
  // Held while a request runs; the background cancels it when the port drops (tab closed or reloaded).
  const port = useRef<chrome.runtime.Port>();
  const generation = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterMove = useRef<{ index: number; up: boolean }>();
  const list = useRef<HTMLOListElement>(null);
  const release = () => { const current = port.current; port.current = undefined; try { current?.disconnect(); } catch { /* Already closed. */ } };
  useEffect(() => () => {
    // Leaving the page cancels a request that is still running.
    generation.current++;
    if (active.current) void chrome.runtime.sendMessage({ target: "background", type: "text-playlist-cancel", requestId: active.current }).catch(() => {});
    release();
  }, []);
  // Each new proposal moves focus to its heading so screen readers announce it.
  useLayoutEffect(() => { if (proposalVersion) heading.current?.focus(); }, [proposalVersion]);
  useLayoutEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = undefined;
    const buttons = [...list.current?.children[target.index]?.querySelectorAll<HTMLButtonElement>("button") ?? []];
    // The same direction when it can still move, otherwise the other one.
    const preferred = target.up ? [buttons[0], buttons[1]] : [buttons[1], buttons[0]];
    preferred.find(button => button && !button.disabled)?.focus();
  }, [proposal?.tracks]);

  const fail = (reply: unknown, settings = false) => setMessage({ text: formatAppError(reply, "dashboardFailed"), error: true,
    settings: settings || (reply as { errorCode?: unknown } | undefined)?.errorCode === "errAiHostPermissionRequired" });

  async function approve(current: AiTarget): Promise<string | undefined> {
    const revision = data.settings.ai.updatedAt;
    if (hasAiConsent(data, "playlist")) return revision;
    if (!consented) { setMessage({ text: t("textPlaylistNeedsPrivacyConsent"), error: true, settings: true }); return; }
    if (!await confirmAiUse(current, current.mode === "http" ? () => requestAiOrigin(current.baseUrl) : undefined)) return;
    const reply: AiSettingsUpdateResult | undefined = await chrome.runtime.sendMessage({ target: "background", type: "settings-update",
      settings: { ai: data.settings.ai, ...(data.settings.aiLocal ? { aiLocal: data.settings.aiLocal } : {}) },
      aiApprovals: [aiTarget(current)], aiRevision: revision });
    if (!reply?.ok) { fail(reply, true); return; }
    return reply.aiRevision;
  }

  async function review(): Promise<void> {
    if (busy.current || !target) return;
    busy.current = true;
    setMessage(undefined);
    try {
      const text = cleanTextPlaylistInput(input);
      if (!text) { setMessage({ text: t("errTextPlaylistEmptyInput"), error: true }); return; }
      const revision = await approve(target);
      if (revision === undefined) return;
      const set = selectTextPlaylistCandidates(data.library, text, target.mode, data.aiSongs);
      if (!set.sentCount) { setMessage({ text: t("textPlaylistNoCandidates"), error: true }); return; }
      if (!await confirmTextPlaylistSend(target, text, set)) return;
      const requestId = crypto.randomUUID();
      const current = ++generation.current;
      active.current = requestId;
      release();
      port.current = chrome.runtime.connect({ name: `${TEXT_PLAYLIST_PORT_PREFIX}${requestId}` });
      setSending(true);
      try {
        const reply: TextPlaylistProposalResult | Failure | undefined = await chrome.runtime.sendMessage({ target: "background",
          type: "text-playlist-generate", requestId, input: text, count, consentTarget: aiTarget(target), aiRevision: revision,
          libraryCount: set.libraryCount, sentCount: set.sentCount });
        if (current !== generation.current) return;
        if (!reply?.ok) { fail(reply); return; }
        setProposal({ name: reply.title, description: reply.description, tracks: reply.tracks });
        setProposalVersion(value => value + 1);
      } catch (error) {
        if (current === generation.current) fail(error);
      } finally {
        if (current === generation.current) { active.current = undefined; release(); setSending(false); }
      }
    } finally { busy.current = false; }
  }

  function cancel(): void {
    const requestId = active.current;
    generation.current++;
    active.current = undefined;
    setSending(false);
    setMessage({ text: t("textPlaylistCanceled") });
    release();
    if (requestId) void chrome.runtime.sendMessage({ target: "background", type: "text-playlist-cancel", requestId }).catch(() => {});
  }

  async function save(): Promise<void> {
    if (!proposal?.tracks.length || saving) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const reply: TextPlaylistSaveResult | Failure | undefined = await chrome.runtime.sendMessage({ target: "background", type: "text-playlist-save",
        name: proposal.name.trim() || t("textPlaylistDefaultName"), description: proposal.description.trim(), tracks: proposal.tracks });
      if (!reply?.ok) { fail(reply); return; }
      onSaved(reply.dropped ? t(reply.dropped === 1 ? "textPlaylistSavedDroppedOne" : "textPlaylistSavedDropped", reply.dropped) : t("textPlaylistSaved"), reply.id);
    } catch (error) { fail(error); } finally { setSaving(false); }
  }

  const edit = (patch: Partial<Proposal>) => setProposal(value => value && { ...value, ...patch });
  const move = (from: number, to: number) => setProposal(value => {
    if (!value || to < 0 || to >= value.tracks.length) return value;
    focusAfterMove.current = { index: to, up: to < from };
    const tracks = [...value.tracks];
    tracks.splice(to, 0, tracks.splice(from, 1)[0]);
    return { ...value, tracks };
  });
  const locked = sending || saving;
  const status = message && <p class={message.error ? "status-error" : "description"} role={message.error ? "alert" : "status"}>{message.text}
    {message.settings && <> <button class="text" type="button" onClick={onSettings}>{t("aiSongsOpenAISettings")}</button></>}</p>;

  if (!target || !consented) {
    return <section class="panel text-playlist" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>{t("textPlaylistHeading")}</h2>
      <p>{!consented ? t("textPlaylistNeedsPrivacyConsent") : t("textPlaylistNotConfigured")}</p>
      <div class="actions"><button class="filled" type="button" onClick={onSettings}>{t("aiSongsOpenAISettings")}</button>
        <button class="text" type="button" onClick={close}>{t("textPlaylistClose")}</button></div>
    </section>;
  }

  if (proposal) {
    const empty = !proposal.tracks.length;
    return <section class="panel text-playlist text-playlist-proposal" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} ref={heading} tabIndex={-1}>{t("textPlaylistProposalHeading")}</h2>
      <p class="description">{t("textPlaylistProposalHelp")}</p>
      <p class="description">{t("textPlaylistAiWritten")}</p>
      <form class="playlist-form" onSubmit={event => { event.preventDefault(); void save(); }}>
        <label>{t("playlistPickerPlaylistName")}<input maxLength={80} value={proposal.name} placeholder={t("textPlaylistDefaultName")} disabled={locked}
          onInput={event => edit({ name: event.currentTarget.value })} /></label>
        <label>{t("playlistsDescription")}<textarea maxLength={300} value={proposal.description} disabled={locked}
          onInput={event => edit({ description: event.currentTarget.value })} /></label>
        <p class="description">{trackCount(proposal.tracks.length)}</p>
        <ol class="playlist-tracks" ref={list}>{proposal.tracks.map((track, index) => <li class="panel" key={track.id}>
          <span class="playlist-track-title">{track.title}<span class="description">{playerTrackArtist(track)}</span></span>
          <div class="actions">
            <button type="button" class="text" disabled={locked || index === 0} aria-label={t("textPlaylistMoveUp", track.title)} onClick={() => move(index, index - 1)}>{t("textPlaylistUp")}</button>
            <button type="button" class="text" disabled={locked || index === proposal.tracks.length - 1} aria-label={t("textPlaylistMoveDown", track.title)} onClick={() => move(index, index + 1)}>{t("textPlaylistDown")}</button>
            <button type="button" class="danger text" disabled={locked} aria-label={t("textPlaylistRemoveTrack", track.title)}
              onClick={() => edit({ tracks: proposal.tracks.filter((_, position) => position !== index) })}>{t("textPlaylistRemove")}</button>
          </div>
        </li>)}</ol>
        {empty && <p class="description" id={`${id}-empty`}>{t("textPlaylistNoTracksLeft")}</p>}
        <div class="actions">
          <button class="filled" disabled={locked || empty} aria-describedby={empty ? `${id}-empty` : undefined}>{t("textPlaylistSave")}</button>
          <button type="button" class="tonal" disabled={locked} onClick={() => void review()}>{t("textPlaylistRemake")}</button>
          <button type="button" class="text" disabled={locked} onClick={() => { setProposal(undefined); setMessage(undefined); }}>{t("textPlaylistDiscard")}</button>
          {sending && <button type="button" onClick={cancel}>{t("commonCancel")}</button>}
        </div>
      </form>
      {sending && <p role="status" aria-live="polite">{t("textPlaylistGenerating")}</p>}
      {status}
    </section>;
  }

  const length = codePoints(input);
  return <section class="panel text-playlist" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>{t("textPlaylistHeading")}</h2>
    <p class="description">{t("textPlaylistIntro")}</p>
    <form class="playlist-form" onSubmit={event => { event.preventDefault(); void review(); }}>
      <label>{t("textPlaylistInputLabel")}<textarea value={input} disabled={sending} aria-describedby={`${id}-sent ${id}-length`}
        onInput={event => {
          const value = event.currentTarget.value;
          const limited = codePoints(value) > TEXT_PLAYLIST_INPUT_MAX ? Array.from(value).slice(0, TEXT_PLAYLIST_INPUT_MAX).join("") : value;
          if (limited !== value) event.currentTarget.value = limited;
          setInput(limited);
        }} /></label>
      <p class="description" id={`${id}-sent`}>{t("textPlaylistSentAsIs")}</p>
      <p class="description" id={`${id}-length`}>{t("textPlaylistCharCount", length, TEXT_PLAYLIST_INPUT_MAX)}</p>
      <label>{t("textPlaylistCountLabel")}<select value={String(count)} disabled={sending} onChange={event => setCount(Number(event.currentTarget.value))}>
        {COUNT_OPTIONS.map(option => <option key={option} value={String(option)}>{trackCount(option)}</option>)}</select></label>
      <div class="actions">
        <button class="filled" disabled={sending || !input.trim()}>{t("textPlaylistReview")}</button>
        {sending ? <button type="button" onClick={cancel}>{t("commonCancel")}</button>
          : <button type="button" class="text" onClick={close}>{t("textPlaylistClose")}</button>}
      </div>
    </form>
    {sending && <p role="status" aria-live="polite">{t("textPlaylistGenerating")}</p>}
    {status}
  </section>;
}
