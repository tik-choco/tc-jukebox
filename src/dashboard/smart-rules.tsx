import type { SmartRule } from "../shared/smart-playlists";

const fields: [SmartRule["field"], string][] = [
  ["tag", "タグを含む"], ["tagNot", "タグを含まない"], ["liked", "いいね"],
  ["excludeDisliked", "好みでないを除く"], ["playsMin", "再生回数 ≥ N"],
  ["playsMax", "再生回数 ≤ N"], ["addedWithinDays", "追加日が N 日以内"],
  ["source", "出どころ"], ["title", "曲名に含む"], ["artist", "アーティストに含む"],
];
const numeric = (field: SmartRule["field"]) => ["playsMin", "playsMax", "addedWithinDays"].includes(field);
const boolean = (field: SmartRule["field"]) => ["liked", "excludeDisliked"].includes(field);

export function SmartRules({ rules, pending, change }: {
  rules: SmartRule[]; pending: boolean; change: (rules: SmartRule[]) => void;
}) {
  const update = (index: number, rule: SmartRule) => change(rules.map((item, at) => at === index ? rule : item));
  return <fieldset class="smart-rules"><legend>条件</legend>
    {rules.map((rule, index) => <div class="smart-rule" key={index}>
      <label>条件 {index + 1}<select disabled={pending} value={rule.field} onChange={event => {
        const field = event.currentTarget.value as SmartRule["field"];
        update(index, { field, value: boolean(field) ? true : numeric(field) ? 0 : field === "source" ? "youtube" : "" });
      }}>{fields.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      {boolean(rule.field) ? <label>値<select disabled={pending} value={String(rule.value)} onChange={event => update(index, { ...rule, value: event.currentTarget.value === "true" })}>
        <option value="true">はい</option><option value="false">いいえ</option>
      </select></label> : rule.field === "source" ? <label>出どころ<select disabled={pending} value={String(rule.value)} onChange={event => update(index, { ...rule, value: event.currentTarget.value })}>
        <option value="youtube">YouTube</option><option value="spotify">Spotify</option><option value="ai">AI 曲</option>
      </select></label> : <label>{numeric(rule.field) ? "数値" : "文字"}<input disabled={pending} type={numeric(rule.field) ? "number" : "text"}
        min={0} max={rule.field === "addedWithinDays" ? 36500 : 1000000000} maxLength={200} required
        value={String(rule.value)} onInput={event => update(index, { ...rule, value: numeric(rule.field) ? Number(event.currentTarget.value) : event.currentTarget.value })} /></label>}
      <button class="text danger" type="button" disabled={pending || rules.length <= 1} aria-label={`条件 ${index + 1} を削除`} onClick={() => change(rules.filter((_, at) => at !== index))}>条件を削除</button>
    </div>)}
    <button class="tonal" type="button" disabled={pending || rules.length >= 20} onClick={() => change([...rules, { field: "tag", value: "" }])}>条件を追加</button>
  </fieldset>;
}
