import { localizedMessage as t } from "../shared/localized-message";
import type { PopupRequest } from "../shared/messages";

type Props = { enabled: boolean; tabHidden: boolean; hiddenSites: string[]; tabId?: number; host?: string; pending: boolean; send: (request: PopupRequest) => Promise<boolean> };

export function OverlayVisibility({ enabled, tabHidden, hiddenSites, tabId, host, pending, send }: Props) {
  const unavailable = !host || tabId === undefined;
  const visibility = (scope: "tab" | "site", visible: boolean) => {
    if (tabId === undefined || !host) return;
    const request = { target: "background", type: "popup-overlay", tabId, visible } as const;
    void send(scope === "site" ? { ...request, scope, host } : { ...request, scope });
  };
  return <fieldset class="overlay-visibility" disabled={pending}>
    <legend>{t("popupMiniPlayer")}</legend>
    <Toggle label={t("popupShowMiniPlayer")} checked={enabled} change={value => { void send({ target: "background", type: "settings-update", settings: { overlayEnabled: value } }); }} />
    <p class="site-name">{host ?? t("popupUnknownSite")}</p>
    <Toggle label={t("popupShowInTab")} checked={!tabHidden} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("tab", value)} />
    <Toggle label={t("popupShowOnSite")} checked={Boolean(host && !hiddenSites.includes(host))} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("site", value)} />
    {unavailable && <p class="hint" id="site-unavailable">{t("popupSiteUnavailable")}</p>}
  </fieldset>;
}

function Toggle({ label, checked, disabled, describedBy, change }: { label: string; checked: boolean; disabled?: boolean; describedBy?: string; change: (checked: boolean) => void }) {
  return <label class="toggle-row"><span>{label}</span><input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={describedBy} onChange={event => {
    const value = event.currentTarget.checked;
    event.currentTarget.checked = checked;
    change(value);
  }} /></label>;
}
