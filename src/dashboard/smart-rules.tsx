import { useEffect, useRef, useState } from "preact/hooks";
import { localizedMessage as t } from "../shared/localized-message";
import type { MessageKey } from "../shared/localized-message";
import { SMART_AXIS_FIELDS, isSmartAxisField } from "../shared/smart-playlists";
import type { SmartAxisField, SmartRule } from "../shared/smart-playlists";

const fields: [SmartRule["field"], string][] = [
  ["tag", t("smartRulesIncludesTag")], ["tagNot", t("smartRulesExcludesTag")], ["liked", t("friendsLiked")],
  ["excludeDisliked", t("smartRulesExcludeDislikedTracks")], ["playsMin", t("smartRulesPlayCountN")],
  ["playsMax", t("smartRulesPlayCountN2")], ["addedWithinDays", t("smartRulesAddedWithinNDays")],
  ["source", t("smartRulesSource")], ["title", t("smartRulesTitleContains")], ["artist", t("smartRulesArtistContains")],
  ["energyMin", t("smartRulesEnergyMin")], ["energyMax", t("smartRulesEnergyMax")], ["moodMin", t("smartRulesMoodMin")],
  ["moodMax", t("smartRulesMoodMax")], ["soundMin", t("smartRulesSoundMin")], ["soundMax", t("smartRulesSoundMax")],
];
const numeric = (field: SmartRule["field"]) => ["playsMin", "playsMax", "addedWithinDays"].includes(field);
const boolean = (field: SmartRule["field"]) => ["liked", "excludeDisliked"].includes(field);
const sources = ["youtube", "spotify", "ai"];
/** Axis values this editor can show: numbers in -1..1. Others come from newer versions and stay as written. */
const axisValue = (value: unknown) => typeof value === "number" && value >= -1 && value <= 1;
/** Rules this editor can change. Rules, sources and axis values from newer versions stay read-only and as written. */
const editable = (rule: SmartRule) => fields.some(([field]) => field === rule.field)
  && (rule.field !== "source" || sources.includes(String(rule.value)))
  && (!isSmartAxisField(rule.field) || axisValue(rule.value));
const axisScales: readonly MessageKey[] = ["smartRulesEnergyScale", "smartRulesMoodScale", "smartRulesSoundScale"];
const twoDecimals = (value: number) => (Math.round(value * 100) / 100).toFixed(2);
/** Where the editor shows the error for axes whose lower bound is above the upper bound. */
export const AXIS_RANGE_ERROR_ID = "smart-axis-range-error";

/**
 * A lower bound above the upper bound on the same axis leaves an AND list empty, so the editor refuses to save it.
 * Bounds are compared clamped to -1..1, as selection does. Returns the axes in conflict (none when empty).
 */
export function axisRangeConflict(mode: string, rules: readonly SmartRule[]): number[] {
  if (mode !== "and") return [];
  const lower = [-1, -1, -1], upper = [1, 1, 1];
  for (const { field, value } of rules) {
    if (!isSmartAxisField(field) || typeof value !== "number" || !Number.isFinite(value)) continue;
    const [axis, bound] = SMART_AXIS_FIELDS[field];
    const clamped = Math.min(1, Math.max(-1, value));
    if (bound === "min") lower[axis] = Math.max(lower[axis], clamped);
    else upper[axis] = Math.min(upper[axis], clamped);
  }
  return [0, 1, 2].filter(axis => lower[axis] > upper[axis] + 1e-9);
}

/** Shows two decimals; keeps the stored value untouched until the person edits it, then rounds it to two decimals on commit. */
function AxisInput({ index, field, label, value, pending, invalid, change }: {
  index: number; field: SmartAxisField; label: string; value: number; pending: boolean; invalid: boolean; change: (value: number) => void;
}) {
  const [text, setText] = useState(() => twoDecimals(value));
  const edited = useRef(false);
  useEffect(() => {
    if (Number(text) !== value && !(edited.current && text.trim() === "")) setText(twoDecimals(value));
  }, [value]);
  const scale = t(axisScales[SMART_AXIS_FIELDS[field][0]]);
  return <label>{scale}<input disabled={pending} type="number" min={-1} max={1} step="any" required
    aria-label={t("smartRulesAxisValueLabel", index + 1, label, scale)} aria-invalid={invalid ? "true" : undefined}
    aria-describedby={invalid ? AXIS_RANGE_ERROR_ID : undefined} value={text} onInput={event => {
      const input = event.currentTarget.value;
      edited.current = true;
      setText(input);
      if (input.trim() !== "" && Number.isFinite(Number(input))) change(Number(input));
    }} onChange={event => {
      const input = event.currentTarget.value;
      if (!edited.current || input.trim() === "" || !Number.isFinite(Number(input))) return;
      const rounded = Math.round(Number(input) * 100) / 100;
      setText(twoDecimals(rounded));
      if (rounded !== value) change(rounded);
    }} /></label>;
}

export function SmartRules({ rules, pending, invalidAxes = [], change }: {
  rules: SmartRule[]; pending: boolean; invalidAxes?: readonly number[]; change: (rules: SmartRule[]) => void;
}) {
  const update = (index: number, rule: SmartRule) => change(rules.map((item, at) => at === index ? rule : item));
  return <fieldset class="smart-rules"><legend>{t("smartRulesRule")}</legend>
    {rules.map((rule, index) => <div class="smart-rule" key={index}>
      {!editable(rule) ? <p class="smart-rule-fixed">{t("smartRulesRule2")}{index + 1}<span class="smart-rule-fixed-text">{t("smartRulesUnsupportedRule")}</span></p> : <>
      <label>{t("smartRulesRule2")}{index + 1}<select disabled={pending} value={rule.field} onChange={event => {
        const field = event.currentTarget.value as SmartRule["field"];
        update(index, { field, value: boolean(field) ? true : numeric(field) || isSmartAxisField(field) ? 0 : field === "source" ? "youtube" : "" });
      }}>{fields.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      {isSmartAxisField(rule.field) ? <AxisInput key={rule.field} index={index} field={rule.field} label={fields.find(([field]) => field === rule.field)![1]}
        value={rule.value as number} pending={pending} invalid={invalidAxes.includes(SMART_AXIS_FIELDS[rule.field][0])} change={value => update(index, { ...rule, value })} />
      : boolean(rule.field) ? <label>{t("smartRulesValue")}<select disabled={pending} value={String(rule.value)} onChange={event => update(index, { ...rule, value: event.currentTarget.value === "true" })}>
        <option value="true">{t("smartRulesYes")}</option><option value="false">{t("smartRulesNo")}</option>
      </select></label> : rule.field === "source" ? <label>{t("smartRulesSource")}<select disabled={pending} value={String(rule.value)} onChange={event => update(index, { ...rule, value: event.currentTarget.value })}>
        <option value="youtube">YouTube</option><option value="spotify">Spotify</option><option value="ai">{t("smartRulesAITrack")}</option>
      </select></label> : <label>{numeric(rule.field) ? t("smartRulesNumber") : t("smartRulesText")}<input disabled={pending} type={numeric(rule.field) ? "number" : "text"}
        min={0} max={rule.field === "addedWithinDays" ? 36500 : 1000000000} maxLength={200} required
        value={String(rule.value)} onInput={event => update(index, { ...rule, value: numeric(rule.field) ? Number(event.currentTarget.value) : event.currentTarget.value })} /></label>}
      </>}
      <button class="text danger" type="button" disabled={pending || rules.length <= 1} aria-label={t("smartRulesRemoveRule1", index + 1)} onClick={() => change(rules.filter((_, at) => at !== index))}>{t("smartRulesRemoveRule")}</button>
    </div>)}
    <button class="tonal" type="button" disabled={pending || rules.length >= 20} onClick={() => change([...rules, { field: "tag", value: "" }])}>{t("smartRulesAddRule")}</button>
  </fieldset>;
}
