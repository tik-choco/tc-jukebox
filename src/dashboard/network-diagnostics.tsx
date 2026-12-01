import { MotionIcon, useCopyFeedback } from "../shared/motion-icon";
import { useEffect, useRef, useState } from "preact/hooks";
import { diagnosticBrowserVersion, exportNetworkDiagnostics, NETWORK_DIAGNOSTICS_KEY } from "../shared/network-diagnostics";
import type { NetworkDiagnosticEntry, NetworkDiagnosticsResult } from "../shared/network-diagnostics";
import { BUILD_ID } from "../shared/build-info";
import "./network-diagnostics.css";

export function NetworkDiagnosticsPanel({ showDeveloperInfo }: { showDeveloperInfo: boolean }) {
  return showDeveloperInfo ? <NetworkDiagnosticsControls /> : null;
}

function NetworkDiagnosticsControls() {
  const copyFeedback = useCopyFeedback();
  const [snapshot, setSnapshot] = useState<NetworkDiagnosticsResult>({ enabled: false, entries: [], network: "offline" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [kind, setKind] = useState("");
  const [level, setLevel] = useState("");
  const generation = useRef(0);

  const request = async (action: "snapshot" | "clear" | "configure", enabled?: boolean) => {
    const current = ++generation.current;
    const reply = await chrome.runtime.sendMessage({ target: "background", type: "network-diagnostics", action, ...(enabled === undefined ? {} : { enabled }) });
    if (!reply || reply.ok === false || !Array.isArray(reply.entries)) throw new Error("unavailable");
    if (current === generation.current) setSnapshot(reply);
    return reply as NetworkDiagnosticsResult;
  };

  useEffect(() => {
    let active = true;
    const refresh = () => { void request("snapshot").catch(() => { if (active) setNotice("ネットワークログを取得できませんでした。"); }); };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !(NETWORK_DIAGNOSTICS_KEY in changes || "settings" in changes)) return;
      // Remove the displayed copy immediately when recording or developer mode is disabled.
      const settings = changes.settings?.newValue as { showDeveloperInfo?: boolean } | undefined;
      if (changes[NETWORK_DIAGNOSTICS_KEY]?.newValue === false || settings?.showDeveloperInfo === false) {
        generation.current++;
        setSnapshot(previous => ({ ...previous, enabled: false, entries: [] }));
      }
      refresh();
    };
    refresh();
    chrome.storage.onChanged.addListener(changed);
    return () => { active = false; generation.current++; chrome.storage.onChanged.removeListener(changed); };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setNotice("");
    try { await action(); }
    catch { setNotice("操作できませんでした。もう一度お試しください。"); }
    finally { setBusy(false); }
  };
  const exportText = async () => {
    const current = await request("snapshot");
    return exportNetworkDiagnostics(current.entries, {
      extensionVersion: chrome.runtime.getManifest().version,
      buildId: BUILD_ID,
      browser: diagnosticBrowserVersion(navigator), network: current.network,
    });
  };
  const rows = snapshot.entries.filter(entry => (!kind || entry.kind === kind) && (!level || entry.level === level));

  return <section class="panel settings-panel network-diagnostics" aria-labelledby="network-diagnostics-heading">
    <h2 id="network-diagnostics-heading">ネットワークログ</h2>
    <label class="toggle-row"><input type="checkbox" role="switch" checked={snapshot.enabled} disabled={busy}
      onChange={event => {
        const enabled = event.currentTarget.checked;
        event.currentTarget.checked = snapshot.enabled;
        if (!enabled) setSnapshot(previous => ({ ...previous, enabled: false, entries: [] }));
        void run(async () => { await request("configure", enabled); });
      }} />この端末でネットワークログを記録する</label>
    <p class="description">このスイッチはほかの端末と同期しません。開発者向けの情報と、このスイッチが両方オンの間だけ記録します。ログは端末内のメモリに置き、オフにすると消去します。</p>
    {snapshot.enabled && <>
      <div class="network-diagnostics-filters">
        <label>種類<select value={kind} onChange={event => setKind(event.currentTarget.value)}>
          <option value="">すべて</option><option value="p2p">P2P</option><option value="wire">ワイヤ</option><option value="status">接続状態</option><option value="http">HTTP</option><option value="ai">AI</option>
        </select></label>
        <label>重要度<select value={level} onChange={event => setLevel(event.currentTarget.value)}>
          <option value="">すべて</option><option value="info">情報</option><option value="warn">警告</option><option value="error">エラー</option>
        </select></label>
      </div>
      <p class="description" id="network-diagnostics-export-help">コピー・保存するログでは、トークン・API キー・曲名・DID・生のピア ID・クエリ・IP アドレスなどを伏せています。外部への自動送信はありません。</p>
      <div class="actions" aria-describedby="network-diagnostics-export-help">
        <button type="button" disabled={busy} onClick={() => void run(async () => { await request("snapshot"); })}>更新</button>
        <button class="icon-label motion-press" type="button" disabled={busy} onClick={() => void run(async () => { await navigator.clipboard.writeText(await exportText()); copyFeedback.show(); setNotice("ネットワークログをコピーしました。"); })}><MotionIcon icon={copyFeedback.icon} />コピー</button>
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          const url = URL.createObjectURL(new Blob([await exportText()], { type: "application/json" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = "tc-jukebox-network-log.json";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          setNotice("ネットワークログをファイルに保存しました。");
        })}>ファイルに保存</button>
        <button type="button" disabled={busy} onClick={() => void run(async () => { await request("clear"); setNotice("ネットワークログを消去しました。"); })}>消去</button>
      </div>
      <p class="description">{rows.length} / {snapshot.entries.length} 件 · 接続状態 {snapshot.network}</p>
      <div class="network-diagnostics-table" tabIndex={0} role="region" aria-label="ネットワークログの一覧">
        <table><thead><tr><th scope="col">時刻</th><th scope="col">発生元</th><th scope="col">種類 / 重要度</th><th scope="col">内容</th></tr></thead>
          <tbody>{rows.map((entry, index) => <LogRow key={`${entry.time}-${entry.source}-${index}`} entry={entry} />)}</tbody>
        </table>
        {!rows.length && <p class="description">該当するログはありません。「更新」で最新のログを取得できます。</p>}
      </div>
    </>}
    {notice && <p role="status" class="description">{notice}</p>}
  </section>;
}

function LogRow({ entry }: { entry: NetworkDiagnosticEntry }) {
  return <tr><td><time dateTime={new Date(entry.time).toISOString()}>{new Date(entry.time).toLocaleTimeString()}</time></td>
    <td>{entry.source}</td><td>{entry.kind} / {entry.level}</td><td><code>{JSON.stringify(entry.details)}</code></td></tr>;
}
