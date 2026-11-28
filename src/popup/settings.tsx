import { useRef, useState } from "preact/hooks";
import type { PopupRequest, PopupSettings, PopupStateResult } from "../shared/messages";
import { confirmInPagePlayback } from "../shared/in-page-consent";

type State = Extract<PopupStateResult, { ok: true }>;
type Props = { data: State; tabId?: number; host?: string; pending: boolean; send: (request: PopupRequest) => Promise<boolean> };

export function QuickSettings({ data, tabId, host, pending, send }: Props) {
  const consent = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const settings = data.settings;
  const unavailable = !host || tabId === undefined;
  const update = (patch: Partial<PopupSettings>) => send({ target: "background", type: "settings-update", settings: patch });
  const visibility = (scope: "tab" | "site", visible: boolean) => {
    if (tabId === undefined || !host) return;
    const request = { target: "background", type: "popup-overlay", tabId, visible } as const;
    void send(scope === "site" ? { ...request, scope, host } : { ...request, scope });
  };
  const inPage = async (value: boolean) => {
    setConfirming(true);
    try {
      if (value) {
        const node = consent.current;
        if (!node || !await confirmInPagePlayback(node.shadowRoot ?? node.attachShadow({ mode: "open" }))) return;
      }
      await update({ inPagePlayback: value ? "on" : "off" });
    } finally { setConfirming(false); }
  };
  return <section aria-labelledby="quick-settings" aria-busy={pending || confirming}>
    <h2 id="quick-settings">クイック設定</h2>
    <fieldset disabled={pending}>
      <legend>ミニプレーヤー</legend>
      <p class="site-name">{host ?? "サイトを取得できません"}</p>
      <Toggle label="このタブで表示" checked={!data.tabHidden} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("tab", value)} />
      <Toggle label="このサイトで表示" checked={Boolean(host && !settings.overlayHiddenSites.includes(host))} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("site", value)} />
      {unavailable && <p class="hint" id="site-unavailable">このページではサイトを確認できないため、タブ・サイトの表示設定を変更できません。</p>}
      <Toggle label="すべてのサイトで表示" checked={settings.overlayEnabled} change={value => { void update({ overlayEnabled: value }); }} />
      <Toggle label="ページ内で再生" checked={settings.inPagePlayback === "on"} change={value => { void inPage(value); }} />
      <Toggle label="聴いた曲を自動で取り込む" checked={settings.autoImport} change={value => { void update({ autoImport: value }); }} />
      <Toggle label="新しい曲を匿名で共有する" checked={settings.shareByDefault} change={value => { void update({ shareByDefault: value }); }} />
      {settings.aiConfigured && <Toggle label="AI タグ付け" checked={settings.aiTaggingEnabled} change={value => { void update({ aiTaggingEnabled: value }); }} />}
    </fieldset>
    <div ref={consent} />
  </section>;
}

function Toggle({ label, checked, disabled, describedBy, change }: { label: string; checked: boolean; disabled?: boolean; describedBy?: string; change: (checked: boolean) => void }) {
  return <label class="toggle-row"><span>{label}</span><input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={describedBy} onChange={event => {
    const value = event.currentTarget.checked;
    event.currentTarget.checked = checked;
    change(value);
  }} /></label>;
}
