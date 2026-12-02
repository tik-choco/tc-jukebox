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
    <legend>ミニプレーヤー</legend>
    <Toggle label="ミニプレーヤーを表示" checked={enabled} change={value => { void send({ target: "background", type: "settings-update", settings: { overlayEnabled: value } }); }} />
    <p class="site-name">{host ?? "サイトを取得できません"}</p>
    <Toggle label="このタブで表示" checked={!tabHidden} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("tab", value)} />
    <Toggle label="このサイトで表示" checked={Boolean(host && !hiddenSites.includes(host))} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("site", value)} />
    {unavailable && <p class="hint" id="site-unavailable">このページではサイトを確認できないため、タブ・サイトの表示設定を変更できません。</p>}
  </fieldset>;
}

function Toggle({ label, checked, disabled, describedBy, change }: { label: string; checked: boolean; disabled?: boolean; describedBy?: string; change: (checked: boolean) => void }) {
  return <label class="toggle-row"><span>{label}</span><input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={describedBy} onChange={event => {
    const value = event.currentTarget.checked;
    event.currentTarget.checked = checked;
    change(value);
  }} /></label>;
}
