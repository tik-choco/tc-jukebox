import { localizedMessage as t } from "../shared/localized-message";
import type { SmartRule } from "../shared/smart-playlists";

const fields: [SmartRule["field"], string][] = [
  ["tag", t("smartRulesIncludesTag")], ["tagNot", t("smartRulesExcludesTag")], ["liked", t("friendsLiked")],
  ["excludeDisliked", t("smartRulesExcludeDislikedTracks")], ["playsMin", t("smartRulesPlayCountN")],
  ["playsMax", t("smartRulesPlayCountN2")], ["addedWithinDays", t("smartRulesAddedWithinNDays")],
  ["source", t("smartRulesSource")], ["title", t("smartRulesTitleContains")], ["artist", t("smartRulesArtistContains")],
];
const numeric = (field: SmartRule["field"]) => ["playsMin", "playsMax", "addedWithinDays"].includes(field);
const boolean = (field: SmartRule["field"]) => ["liked", "excludeDisliked"].includes(field);

export function SmartRules({ rules, pending, change }: {
  rules: SmartRule[]; pending: boolean; change: (rules: SmartRule[]) => void;
}) {
  const update = (index: number, rule: SmartRule) => change(rules.map((item, at) => at === index ? rule : item));
  return <fieldset class="smart-rules"><legend>{t("smartRulesRule")}</legend>
    {rules.map((rule, index) => <div class="smart-rule" key={index}>
      <label>{t("smartRulesRule2")}{index + 1}<select disabled={pending} value={rule.field} onChange={event => {
        const field = event.currentTarget.value as SmartRule["field"];
        update(index, { field, value: boolean(field) ? true : numeric(field) ? 0 : field === "source" ? "youtube" : "" });
      }}>{fields.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      {boolean(rule.field) ? <label>{t("smartRulesValue")}<select disabled={pending} value={String(rule.value)} onChange={event => update(index, { ...rule, value: event.currentTarget.value === "true" })}>
        <option value="true">{t("smartRulesYes")}</option><option value="false">{t("smartRulesNo")}</option>
      </select></label> : rule.field === "source" ? <label>{t("smartRulesSource")}<select disabled={pending} value={String(rule.value)} onChange={event => update(index, { ...rule, value: event.currentTarget.value })}>
        <option value="youtube">YouTube</option><option value="spotify">Spotify</option><option value="ai">{t("smartRulesAITrack")}</option>
      </select></label> : <label>{numeric(rule.field) ? t("smartRulesNumber") : t("smartRulesText")}<input disabled={pending} type={numeric(rule.field) ? "number" : "text"}
        min={0} max={rule.field === "addedWithinDays" ? 36500 : 1000000000} maxLength={200} required
        value={String(rule.value)} onInput={event => update(index, { ...rule, value: numeric(rule.field) ? Number(event.currentTarget.value) : event.currentTarget.value })} /></label>}
      <button class="text danger" type="button" disabled={pending || rules.length <= 1} aria-label={t("smartRulesRemoveRule1", index + 1)} onClick={() => change(rules.filter((_, at) => at !== index))}>{t("smartRulesRemoveRule")}</button>
    </div>)}
    <button class="tonal" type="button" disabled={pending || rules.length >= 20} onClick={() => change([...rules, { field: "tag", value: "" }])}>{t("smartRulesAddRule")}</button>
  </fieldset>;
}
