import { useId, useMemo } from "preact/hooks";
import type { LibraryEntry } from "../core/types";
import { localizedMessage as t } from "../shared/localized-message";
import { MOOD_PRESETS, moodPresetSource, moodPresetsAvailability } from "../shared/mood-presets";
import type { MoodPreset, MoodPresetAvailability, MoodPresetId } from "../shared/mood-presets";
import type { SmartDefinition } from "../shared/smart-playlists";
import type { PlaylistSend } from "./playlist-picker";

function status({ count, few, empty }: MoodPresetAvailability): string {
  if (empty === "no-known-position") return t("moodPresetsNoKnownTags");
  if (empty === "no-match") return t("moodPresetsNoMatch");
  return few ? t("moodPresetsFewTracks", count) : t("moodPresetsTrackCount", count);
}

/**
 * Fixed mood presets, resolved and played on the spot without saving anything.
 * Availability is computed once per library change for all presets.
 */
export function MoodPresets({ library, pending, following, radioAvailable, send, edit, editBlockedBy, openLibrary }: {
  library: readonly LibraryEntry[];
  pending: boolean;
  /** While following a host, playback can only be started by the host. */
  following: boolean;
  /** Whether each preset can start a radio, judged like the taste radio (library, consented recommendations, friends). */
  radioAvailable: Partial<Record<MoodPresetId, boolean>>;
  send: PlaylistSend;
  edit: (initial: { name: string; definition: Readonly<SmartDefinition> }) => void;
  /** ID of the visible reason why a new smart playlist cannot be saved, if any. */
  editBlockedBy?: string;
  openLibrary?: () => void;
}) {
  const availability = useMemo(() => moodPresetsAvailability(library), [library]);
  const id = useId();
  const followId = `${id}-following`;
  const noTags = MOOD_PRESETS.every(preset => availability[preset.id].empty === "no-known-position");
  return <section class="mood-presets" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>{t("moodPresetsHeading")}</h2>
    <p class="description">{t("moodPresetsDescription")}</p>
    {following && <p class="description" id={followId}>{t("moodPresetsFollowingUnavailable")}</p>}
    {noTags && <div class="mood-presets-help"><p class="description">{t("moodPresetsTagHelp")}</p>
      {openLibrary && <button class="text" type="button" onClick={openLibrary}>{t("recsOpenLibrary")}</button>}</div>}
    <div class="mood-preset-list">{MOOD_PRESETS.map(preset => <MoodPresetCard key={preset.id} preset={preset} availability={availability[preset.id]}
      pending={pending} following={following} radioAvailable={radioAvailable[preset.id] === true} followId={followId} send={send} edit={edit} editBlockedBy={editBlockedBy} statusId={`${id}-${preset.id}`} />)}</div>
  </section>;
}

function MoodPresetCard({ preset, availability, pending, following, radioAvailable, followId, send, edit, editBlockedBy, statusId }: {
  preset: MoodPreset; availability: MoodPresetAvailability; pending: boolean; following: boolean; radioAvailable: boolean; followId: string;
  send: PlaylistSend; edit: (initial: { name: string; definition: Readonly<SmartDefinition> }) => void;
  editBlockedBy?: string; statusId: string;
}) {
  const name = t(preset.nameKey);
  const playable = availability.count > 0;
  // While following, the button stays focusable (aria-disabled) so the reason can be read from the keyboard.
  const blocked = following && playable;
  const radioBlocked = following && radioAvailable;
  const radioReasonId = `${statusId}-radio`;
  return <article class="panel mood-preset-card" data-preset={preset.id}>
    <h3>{name}</h3>
    <p id={statusId} class={availability.few && playable ? "description mood-preset-few" : "description"}>{status(availability)}</p>
    <div class="actions">
      <button class="tonal" type="button" disabled={pending || !playable} aria-disabled={blocked ? "true" : undefined}
        aria-describedby={blocked ? `${statusId} ${followId}` : statusId} aria-label={t("moodPresetsPlayLabel", name)}
        onClick={() => { if (!blocked) void send({ type: "play", source: moodPresetSource(preset.id) }, t("moodPresetsPlaybackStarted", name)); }}>{t("moodPresetsPlay")}</button>
      <button class="text" type="button" disabled={pending || !radioAvailable} aria-disabled={radioBlocked ? "true" : undefined}
        aria-describedby={radioBlocked ? followId : !radioAvailable ? radioReasonId : undefined} aria-label={t("moodPresetsRadioLabel", name)}
        onClick={() => { if (!radioBlocked) void send({ type: "radio-start", seed: { kind: "preset", id: preset.id } }, t("radioStarted")); }}>{t("moodPresetsRadio")}</button>
      <button class="text" type="button" disabled={pending || !!editBlockedBy} aria-describedby={editBlockedBy} aria-label={t("moodPresetsEditLabel", name)}
        onClick={() => edit({ name, definition: preset.definition })}>{t("moodPresetsEdit")}</button>
    </div>
    {!radioAvailable && <p id={radioReasonId} class="description">{t("moodPresetsRadioUnavailable")}</p>}
  </article>;
}
