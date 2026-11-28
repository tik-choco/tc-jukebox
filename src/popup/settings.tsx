import { ConsentPanel } from "../dashboard/onboarding";
import type { PopupRequest, PopupSettings, PopupStateResult } from "../shared/messages";

type State = Extract<PopupStateResult, { ok: true }>;
type Props = { data: State; tabId?: number; host?: string; pending: boolean; send: (request: PopupRequest) => Promise<boolean> };

export function QuickSettings({ data, tabId, host, pending, send }: Props) {
  const settings = data.settings;
  const unavailable = !host || tabId === undefined;
  const update = (patch: Partial<PopupSettings>) => send({ target: "background", type: "settings-update", settings: patch });
  const visibility = (scope: "tab" | "site", visible: boolean) => {
    if (tabId === undefined || !host) return;
    const request = { target: "background", type: "popup-overlay", tabId, visible } as const;
    void send(scope === "site" ? { ...request, scope, host } : { ...request, scope });
  };
  return <section aria-labelledby="quick-settings" aria-busy={pending}>
    <h2 id="quick-settings">クイック設定</h2>
    <fieldset disabled={pending}>
      <legend>ミニプレーヤー</legend>
      <p class="site-name">{host ?? "サイトを取得できません"}</p>
      <Toggle label="このタブで表示" checked={!data.tabHidden} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("tab", value)} />
      <Toggle label="このサイトで表示" checked={Boolean(host && !settings.overlayHiddenSites.includes(host))} disabled={unavailable} describedBy={unavailable ? "site-unavailable" : undefined} change={value => visibility("site", value)} />
      {unavailable && <p class="hint" id="site-unavailable">このページではサイトを確認できないため、タブ・サイトの表示設定を変更できません。</p>}
      <Toggle label="ミニプレーヤーを表示" checked={settings.overlayEnabled} change={value => { void update({ overlayEnabled: value }); }} />
      <div class="playback-setting">
        <span id="playback-target-label">再生のしかた</span>
        <div class="segmented" role="group" aria-labelledby="playback-target-label">
          <button type="button" aria-pressed={settings.playbackTarget === "tab"} aria-label="裏の YouTube タブ (ミニプレーヤーから操作)" onClick={() => { void update({ playbackTarget: "tab" }); }}>YouTube タブ</button>
          <button type="button" aria-pressed={settings.playbackTarget === "panel"} onClick={() => { void update({ playbackTarget: "panel" }); }}>サイドパネル</button>
        </div>
        <p class="hint">YouTube タブは裏で再生し、ミニプレーヤーから操作できます。</p>
      </div>
      <p class="hint">どちらの再生方法も、閲覧中のサイトを YouTube に伝えません。</p>
      <Toggle label="新しい曲を匿名で共有する" describedBy={data.state.consentPending || settings.consent?.global !== "share" ? "sharing-unavailable" : undefined} disabled={data.state.consentPending || settings.consent?.global !== "share"} checked={settings.shareByDefault} change={value => { void update({ shareByDefault: value }); }} />
      {(data.state.consentPending || settings.consent?.global !== "share") && <p id="sharing-unavailable" class="hint">匿名での共有を設定すると変更できます。</p>}
      {settings.aiConfigured && <><Toggle label="AI タグ付け" describedBy={data.state.consentPending ? "ai-tagging-unavailable" : undefined} disabled={data.state.consentPending} checked={settings.aiTaggingEnabled} change={value => { void update({ aiTaggingEnabled: value }); }} />{data.state.consentPending && <p id="ai-tagging-unavailable" class="hint">はじめにでネットワーク機能を設定すると変更できます。</p>}</>}
    </fieldset>
    <details class="privacy-settings" open={!settings.consent}>
      <summary>共有とプライバシー</summary>
      <ConsentPanel consent={settings.consent} pending={pending} compact send={request => send({ target: "background", ...request })} />
    </details>
  </section>;
}

function Toggle({ label, checked, disabled, describedBy, change }: { label: string; checked: boolean; disabled?: boolean; describedBy?: string; change: (checked: boolean) => void }) {
  return <label class="toggle-row"><span>{label}</span><input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={describedBy} onChange={event => {
    const value = event.currentTarget.checked;
    event.currentTarget.checked = checked;
    change(value);
  }} /></label>;
}
