import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import { confirmDialog } from "../shared/confirm-dialog";
import { generateTheme, THEME_PRESETS } from "../shared/theme-colors";
import { MAX_CUSTOM_THEMES, parseCustomTheme } from "../shared/theme-settings";
import type { CustomTheme, ThemeAppearance } from "../shared/theme-settings";
import type { DashboardRequest } from "../shared/messages";
import type { Settings } from "../shared/storage";
import "./appearance-settings.css";

type Command<T = DashboardRequest> = T extends DashboardRequest ? Omit<T, "target"> : never;
type Props = { settings: Settings; pending: boolean; send: (message: Command, success?: string) => Promise<boolean> };
const appearances: { id: ThemeAppearance; label: string }[] = [
  { id: "system", label: "システムに従う" }, { id: "light", label: "ライト" }, { id: "dark", label: "ダーク" },
];

function customSwatches(theme: CustomTheme, mode: "light" | "dark") {
  const { tokens } = generateTheme(theme, mode);
  return { primary: tokens["--color-primary"], secondary: tokens["--color-secondary"],
    accent: tokens["--color-tertiary"], surface: tokens["--color-surface"] };
}

export function AppearanceSettings({ settings, pending, send }: Props) {
  const [selected, setSelected] = useState(settings.theme);
  const [appearance, setAppearance] = useState(settings.appearance);
  const [themes, setThemes] = useState(settings.customThemes);
  const [draft, setDraft] = useState<CustomTheme>();
  const [preview, setPreview] = useState<"light" | "dark">("light");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const saving = useRef(false);
  useEffect(() => { setSelected(settings.theme); }, [settings.theme]);
  useEffect(() => { setAppearance(settings.appearance); }, [settings.appearance]);
  useEffect(() => { setThemes(settings.customThemes); }, [settings.customThemes]);
  const generated = useMemo(() => draft ? { light: generateTheme(draft, "light"), dark: generateTheme(draft, "dark") } : undefined, [draft]);
  const disabled = pending || busy;
  const selectedCustom = themes.find(theme => theme.id === selected);
  const existing = draft && themes.some(theme => theme.id === draft.id);
  const atLimit = themes.length >= MAX_CUSTOM_THEMES;

  async function update(patch: Partial<Settings>, success: string) {
    if (pending || saving.current) return false;
    saving.current = true;
    setBusy(true);
    setNotice("");
    try {
      const saved = await send({ type: "settings-update", settings: patch }, success);
      if (saved) {
        if (patch.theme !== undefined) setSelected(patch.theme);
        if (patch.appearance !== undefined) setAppearance(patch.appearance);
        if (patch.customThemes !== undefined) setThemes(patch.customThemes);
      }
      return saved;
    } catch { setNotice("外観を保存できませんでした。もう一度お試しください。"); return false; }
    finally { saving.current = false; setBusy(false); }
  }

  async function selectTheme(id: string) {
    if (pending || saving.current || id === selected) return;
    const previous = selected;
    setSelected(id);
    if (!await update({ theme: id }, "テーマを変更しました。")) setSelected(previous);
  }

  function navigateThemes(event: JSX.TargetedKeyboardEvent<HTMLFieldSetElement>) {
    const direction = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1
      : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
    if (!direction && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    if (disabled) return;
    const radios = [...event.currentTarget.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    const index = radios.indexOf(event.target as HTMLInputElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? radios.length - 1
      : (index + direction + radios.length) % radios.length;
    radios[next]?.focus();
    radios[next]?.click();
  }

  const choices = useMemo(() => [
    ...THEME_PRESETS.map(theme => ({ id: theme.id,
      name: theme.name.ja === theme.name.en ? theme.name.ja : `${theme.name.ja} (${theme.name.en})`,
      swatches: theme.swatches,
    })),
    ...themes.map(theme => ({ id: theme.id, name: theme.name,
      swatches: { light: customSwatches(theme, "light"), dark: customSwatches(theme, "dark") },
    })),
  ], [themes]);

  function create() {
    const seed = selectedCustom ?? THEME_PRESETS.find(theme => theme.id === selected)?.seed ?? THEME_PRESETS[0].seed;
    setDraft({ id: `custom-${crypto.randomUUID()}`, name: "カスタムテーマ", accent: seed.accent, surface: seed.surface });
    setNotice("");
  }

  async function save() {
    if (!draft || (!existing && atLimit)) return;
    try {
      const theme = parseCustomTheme(draft);
      const customThemes = existing ? themes.map(item => item.id === theme.id ? theme : item) : [...themes, theme];
      if (await update({ customThemes, theme: theme.id }, "テーマを保存して適用しました。")) setDraft(undefined);
    } catch { setNotice("名前は 1〜40 文字、色は #rrggbb で入力してください。"); }
  }

  async function duplicate() {
    if (!selectedCustom || atLimit) return;
    const copy = parseCustomTheme({ ...selectedCustom, id: `custom-${crypto.randomUUID()}`, name: `${selectedCustom.name.slice(0, 35)} のコピー` });
    await update({ customThemes: [...themes, copy], theme: copy.id }, "テーマを複製しました。");
  }

  async function remove() {
    if (!selectedCustom || !await confirmDialog({ title: "テーマを削除しますか", description: `「${selectedCustom.name}」を削除して標準テーマに切り替えます。`, confirmLabel: "削除する", danger: true })) return;
    if (await update({ customThemes: themes.filter(theme => theme.id !== selectedCustom.id), theme: "standard" }, "テーマを削除しました。")) setDraft(undefined);
  }

  return <section class="panel settings-panel appearance-settings" aria-labelledby="appearance-heading">
    <h2 id="appearance-heading">外観</h2>
    <p class="description">既定の「標準」は作業の邪魔になりにくい落ち着いた配色です。ほかのテーマでは配色とロゴの書体が変わります。</p>
    <fieldset class="theme-picker" aria-busy={busy} onKeyDown={navigateThemes}>
      <legend>テーマ</legend>
      <div class="theme-grid">
        {choices.map(theme => <label class="theme-choice" key={theme.id}>
          <input type="radio" name="appearance-theme" value={theme.id} checked={selected === theme.id}
            aria-disabled={disabled} aria-label={theme.name}
            onClick={event => { if (disabled || saving.current) event.preventDefault(); }}
            onChange={() => void selectTheme(theme.id)} />
          <span class="theme-choice-name">{theme.name}</span>
          <span class="theme-swatches" aria-hidden="true">
            {(["light", "dark"] as const).map(mode => <span class="theme-swatch-row" key={mode}>
              <span>{mode === "light" ? "ライト" : "ダーク"}</span>
              <span class="theme-swatch-colors">{Object.values(theme.swatches[mode]).map(color => <span style={{ backgroundColor: color }} />)}</span>
            </span>)}
          </span>
        </label>)}
      </div>
    </fieldset>
    <div class="segmented" role="group" aria-label="明るさ">
      {appearances.map(item => <button type="button" key={item.id} aria-pressed={appearance === item.id} class={appearance === item.id ? "tonal" : ""} disabled={disabled} onClick={() => void update({ appearance: item.id }, "明るさを変更しました。")}>{item.label}</button>)}
    </div>
    <p class="description">外観の設定とカスタムテーマは、このブラウザーに保存します。</p>
    <div class="actions">
      <button type="button" disabled={disabled || atLimit} onClick={create}>今のテーマをもとに作る</button>
      {selectedCustom && <>
        <button type="button" disabled={disabled} onClick={() => { setDraft({ ...selectedCustom }); setNotice(""); }}>編集</button>
        <button type="button" disabled={disabled || atLimit} onClick={() => void duplicate()}>複製</button>
        <button type="button" class="danger" disabled={disabled} onClick={() => void remove()}>削除</button>
      </>}
    </div>
    {atLimit && <p class="description">カスタムテーマは {MAX_CUSTOM_THEMES} 件まで保存できます。追加するには保存済みのテーマを削除してください。</p>}
    {draft && generated && <form class="custom-theme-editor" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h3>{existing ? "カスタムテーマを編集" : "カスタムテーマを作成"}</h3>
      <label>名前<input required maxLength={40} value={draft.name} disabled={disabled} onInput={event => setDraft({ ...draft, name: event.currentTarget.value })} /></label>
      <div class="theme-color-inputs">
        <label>アクセント<input type="color" value={draft.accent} disabled={disabled} onInput={event => setDraft({ ...draft, accent: event.currentTarget.value })} /></label>
        <label>面の色味<input type="color" value={draft.surface} disabled={disabled} onInput={event => setDraft({ ...draft, surface: event.currentTarget.value })} /></label>
      </div>
      <p class="description">2 色をもとに、ライトとダークの配色を生成します。</p>
      <div class="segmented" role="group" aria-label="プレビューの明るさ">
        {(["light", "dark"] as const).map(mode => <button type="button" key={mode} aria-pressed={preview === mode} class={preview === mode ? "tonal" : ""} onClick={() => setPreview(mode)}>{mode === "light" ? "ライト" : "ダーク"}</button>)}
      </div>
      <div class="theme-preview" style={generated[preview].tokens} aria-label="テーマのプレビュー">
        <strong>プレビュー</strong><span class="theme-preview-secondary">曲名とアーティスト</span>
        <div class="actions"><button type="button" class="filled">再生</button><button type="button" class="tonal">ライブラリ</button></div>
        <span class="theme-preview-error">⚠ エラーの表示例</span>
      </div>
      <p class="description" role="status">{generated.light.adjusted || generated.dark.adjusted ? "読みやすさを保つため、選んだ色の明るさを自動調整しました。" : "文字と操作部が読みやすい配色に調整します。"}</p>
      <div class="actions"><button type="submit" class="filled" disabled={disabled || !draft.name.trim() || (!existing && atLimit)}>保存して適用</button><button type="button" class="text" disabled={disabled} onClick={() => setDraft(undefined)}>キャンセル</button></div>
    </form>}
    <p class="description" role="status">{notice}</p>
  </section>;
}
