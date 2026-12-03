import { localizedMessage as t } from "../shared/localized-message";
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
  { id: "system", label: t("appearanceSettingsFollowSystem") }, { id: "light", label: t("appearanceSettingsLight") }, { id: "dark", label: t("appearanceSettingsDark") },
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
    } catch { setNotice(t("appearanceSettingsCouldNotSaveAppearanceSettingsPleaseTryAgain")); return false; }
    finally { saving.current = false; setBusy(false); }
  }

  async function selectTheme(id: string) {
    if (pending || saving.current || id === selected) return;
    const previous = selected;
    setSelected(id);
    if (!await update({ theme: id }, t("appearanceSettingsThemeChanged"))) setSelected(previous);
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
      name: theme.id === "standard" ? t("themeStandard") : theme.id === "neon" ? t("themeNeon") : theme.name.en,
      swatches: theme.swatches,
    })),
    ...themes.map(theme => ({ id: theme.id, name: theme.name,
      swatches: { light: customSwatches(theme, "light"), dark: customSwatches(theme, "dark") },
    })),
  ], [themes]);

  function create() {
    const seed = selectedCustom ?? THEME_PRESETS.find(theme => theme.id === selected)?.seed ?? THEME_PRESETS[0].seed;
    setDraft({ id: `custom-${crypto.randomUUID()}`, name: t("appearanceSettingsCustomTheme"), accent: seed.accent, surface: seed.surface });
    setNotice("");
  }

  async function save() {
    if (!draft || (!existing && atLimit)) return;
    try {
      const theme = parseCustomTheme(draft);
      const customThemes = existing ? themes.map(item => item.id === theme.id ? theme : item) : [...themes, theme];
      if (await update({ customThemes, theme: theme.id }, t("appearanceSettingsThemeSavedAndApplied"))) setDraft(undefined);
    } catch { setNotice(t("appearanceSettingsEnterANameOf140CharactersAnd")); }
  }

  async function duplicate() {
    if (!selectedCustom || atLimit) return;
    const copy = parseCustomTheme({ ...selectedCustom, id: `custom-${crypto.randomUUID()}`, name: t("appearanceSettingsCopyOf1", selectedCustom.name.slice(0, 35)) });
    await update({ customThemes: [...themes, copy], theme: copy.id }, t("appearanceSettingsThemeDuplicated"));
  }

  async function remove() {
    if (!selectedCustom || !await confirmDialog({ title: t("appearanceSettingsDeleteTheme"), description: t("appearanceSettingsDelete1AndSwitchToTheDefaultTheme", selectedCustom.name), confirmLabel: t("friendsRemoveConfirmLabel"), danger: true })) return;
    if (await update({ customThemes: themes.filter(theme => theme.id !== selectedCustom.id), theme: "standard" }, t("appearanceSettingsThemeDeleted"))) setDraft(undefined);
  }

  return <section class="panel settings-panel appearance-settings" aria-labelledby="appearance-heading">
    <h2 id="appearance-heading">{t("dashboardSettingsAppearance")}</h2>
    <p class="description">{t("appearanceSettingsTheDefaultThemeUsesSubduedColorsOtherThemes")}</p>
    <fieldset class="theme-picker" aria-busy={busy} onKeyDown={navigateThemes}>
      <legend>{t("appearanceSettingsTheme")}</legend>
      <div class="theme-grid">
        {choices.map(theme => <label class="theme-choice" key={theme.id}>
          <input type="radio" name="appearance-theme" value={theme.id} checked={selected === theme.id}
            aria-disabled={disabled} aria-label={theme.name}
            onClick={event => { if (disabled || saving.current) event.preventDefault(); }}
            onChange={() => void selectTheme(theme.id)} />
          <span class="theme-choice-name">{theme.name}</span>
          <span class="theme-swatches" aria-hidden="true">
            {(["light", "dark"] as const).map(mode => <span class="theme-swatch-row" key={mode}>
              <span>{mode === "light" ? t("appearanceSettingsLight") : t("appearanceSettingsDark")}</span>
              <span class="theme-swatch-colors">{Object.values(theme.swatches[mode]).map(color => <span style={{ backgroundColor: color }} />)}</span>
            </span>)}
          </span>
        </label>)}
      </div>
    </fieldset>
    <div class="segmented" role="group" aria-label={t("appearanceSettingsBrightness")}>
      {appearances.map(item => <button type="button" key={item.id} aria-pressed={appearance === item.id} class={appearance === item.id ? "tonal" : ""} disabled={disabled} onClick={() => void update({ appearance: item.id }, t("appearanceSettingsBrightnessChanged"))}>{item.label}</button>)}
    </div>
    <p class="description">{t("appearanceSettingsAppearanceSettingsAndCustomThemesAreSavedIn")}</p>
    <div class="actions">
      <button type="button" disabled={disabled || atLimit} onClick={create}>{t("appearanceSettingsCreateFromCurrentTheme")}</button>
      {selectedCustom && <>
        <button type="button" disabled={disabled} onClick={() => { setDraft({ ...selectedCustom }); setNotice(""); }}>{t("appearanceSettingsEdit")}</button>
        <button type="button" disabled={disabled || atLimit} onClick={() => void duplicate()}>{t("appearanceSettingsDuplicate")}</button>
        <button type="button" class="danger" disabled={disabled} onClick={() => void remove()}>{t("dashboardDelete")}</button>
      </>}
    </div>
    {atLimit && <p class="description">{t("appearanceSettingsYouCanSaveUpTo")}{MAX_CUSTOM_THEMES}{t("appearanceSettingsCustomThemesDeleteASavedThemeBeforeAdding")}</p>}
    {draft && generated && <form class="custom-theme-editor" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h3>{existing ? t("appearanceSettingsEditCustomTheme") : t("appearanceSettingsCreateCustomTheme")}</h3>
      <label>{t("appearanceSettingsName")}<input required maxLength={40} value={draft.name} disabled={disabled} onInput={event => setDraft({ ...draft, name: event.currentTarget.value })} /></label>
      <div class="theme-color-inputs">
        <label>{t("appearanceSettingsAccentColor")}<input type="color" value={draft.accent} disabled={disabled} onInput={event => setDraft({ ...draft, accent: event.currentTarget.value })} /></label>
        <label>{t("appearanceSettingsSurfaceTint")}<input type="color" value={draft.surface} disabled={disabled} onInput={event => setDraft({ ...draft, surface: event.currentTarget.value })} /></label>
      </div>
      <p class="description">{t("appearanceSettingsGenerateLightAndDarkPalettesFromTwoColors")}</p>
      <div class="segmented" role="group" aria-label={t("appearanceSettingsPreviewBrightness")}>
        {(["light", "dark"] as const).map(mode => <button type="button" key={mode} aria-pressed={preview === mode} class={preview === mode ? "tonal" : ""} onClick={() => setPreview(mode)}>{mode === "light" ? t("appearanceSettingsLight") : t("appearanceSettingsDark")}</button>)}
      </div>
      <div class="theme-preview" style={generated[preview].tokens} aria-label={t("appearanceSettingsThemePreview")}>
        <strong>{t("appearanceSettingsPreview")}</strong><span class="theme-preview-secondary">{t("appearanceSettingsTrackTitleAndArtist")}</span>
        <div class="actions"><button type="button" class="filled">{t("dashboardPlay")}</button><button type="button" class="tonal">{t("dashboardLibrary")}</button></div>
        <span class="theme-preview-error">{t("appearanceSettingsSampleError")}</span>
      </div>
      <p class="description" role="status">{generated.light.adjusted || generated.dark.adjusted ? t("appearanceSettingsColorBrightnessWasAdjustedAutomaticallyToKeepText") : t("appearanceSettingsColorsAreAdjustedToKeepTextAndControls")}</p>
      <div class="actions"><button type="submit" class="filled" disabled={disabled || !draft.name.trim() || (!existing && atLimit)}>{t("appearanceSettingsSaveAndApply")}</button><button type="button" class="text" disabled={disabled} onClick={() => setDraft(undefined)}>{t("commonCancel")}</button></div>
    </form>}
    <p class="description" role="status">{notice}</p>
  </section>;
}
