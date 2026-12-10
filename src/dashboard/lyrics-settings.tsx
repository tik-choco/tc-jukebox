import { useEffect, useId, useState } from "preact/hooks";
import { resolveAiTarget } from "../shared/ai-config";
import { hasAiConsent } from "../shared/ai-consent";
import type { LocalData, Settings } from "../shared/storage";
import { setLyricsEnabled } from "../shared/lyrics-consent";
import type { LyricsState } from "../shared/lyrics-types";
import { localizedMessage as t } from "../shared/localized-message";

export function LyricsSettings() {
  const [{ enabled, needsReconfirmation }, setState] = useState<LyricsState>({ enabled: false });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    const load = () => {
      void chrome.runtime.sendMessage({ target: "background", type: "lyrics-state" }).then(reply => {
        if (active) setState({ enabled: reply?.enabled === true,
          needsReconfirmation: reply?.needsReconfirmation === true ? true : undefined });
      }).catch(() => { if (active) setState({ enabled: false }); });
    };
    const changed = (_changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === "local") load(); };
    load();
    chrome.storage.onChanged.addListener(changed);
    chrome.permissions?.onRemoved?.addListener(load);
    return () => { active = false; chrome.storage.onChanged.removeListener(changed); chrome.permissions?.onRemoved?.removeListener(load); };
  }, []);
  const toggle = async (value: boolean) => {
    setBusy(true);
    setNotice("");
    try {
      if (await setLyricsEnabled(value)) setState({ enabled: value });
      else if (value) setNotice(t("lyricsConsentRequired"));
    } catch { setNotice(t("lyricsChangeFailed")); }
    finally { setBusy(false); }
  };
  return <section class="panel settings-panel lyrics-settings">
    <h2>{t("lyricsHeading")}</h2>
    <p class="description">{t("lyricsSendDescription")}</p>
    <p class="description">{t("lyricsPrivacyDescription")}</p>
    {needsReconfirmation && <p class="description">{t("lyricsReconfirm")}</p>}
    <label class="toggle-row"><input type="checkbox" role="switch" checked={enabled} disabled={busy} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = enabled; void toggle(value); }} />{t("lyricsToggle")}</label>
    <p class="description">{t("lyricsOffDescription")}</p>
    {notice && <p class="description" role="status">{notice}</p>}
  </section>;
}

type LyricsTranslationSettingsData = Pick<LocalData, "settings" | "consent" | "aiConsent">;

/** Whether the lyrics task has a destination the listener approved. */
export function lyricsTranslationAiReady(data: LyricsTranslationSettingsData): boolean {
  return !!resolveAiTarget(data.settings, "lyrics") && hasAiConsent(data, "lyrics");
}

/** Off by default. Even when on, nothing is sent until the listener presses the button on a track and confirms. */
export function LyricsTranslationSettings({ data, pending, send, onAiSettings }: {
  data: LyricsTranslationSettingsData; pending: boolean;
  send: (message: { type: "settings-update"; settings: Partial<Settings> }) => Promise<boolean>; onAiSettings: () => void;
}) {
  const id = useId();
  const ready = lyricsTranslationAiReady(data);
  const enabled = data.settings.lyricsTranslationEnabled === true;
  return <section class="panel settings-panel lyrics-translation-settings" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>{t("lyricsTranslationHeading")}</h2>
    <p class="description">{t("lyricsTranslationSettingsDescription")}</p>
    {/* Turning it off always works; turning it on needs a usable AI destination. */}
    <label class="toggle-row"><input type="checkbox" role="switch" checked={enabled} disabled={pending || !ready && !enabled}
      aria-describedby={ready ? undefined : `${id}-ai`}
      onChange={event => {
        const value = event.currentTarget.checked;
        event.currentTarget.checked = enabled;
        if (value && !ready) return;
        void send({ type: "settings-update", settings: { lyricsTranslationEnabled: value } });
      }} />
      {t("lyricsTranslationToggle")}</label>
    {!ready && <p class="description" id={`${id}-ai`}>{t("lyricsTranslationNeedsAi")} <button type="button" class="text" onClick={onAiSettings}>{t("lyricsTranslationOpenAiSettings")}</button></p>}
  </section>;
}
