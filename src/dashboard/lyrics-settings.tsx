import { useEffect, useState } from "preact/hooks";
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
