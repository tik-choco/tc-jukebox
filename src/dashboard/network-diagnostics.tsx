import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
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
    const refresh = () => { void request("snapshot").catch(() => { if (active) setNotice(t("networkDiagnosticsCouldNotLoadNetworkLogs")); }); };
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
    catch { setNotice(t("networkDiagnosticsTheOperationFailedPleaseTryAgain")); }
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
    <h2 id="network-diagnostics-heading">{t("networkDiagnosticsNetworkLogs")}</h2>
    <label class="toggle-row"><input type="checkbox" role="switch" checked={snapshot.enabled} disabled={busy}
      onChange={event => {
        const enabled = event.currentTarget.checked;
        event.currentTarget.checked = snapshot.enabled;
        if (!enabled) setSnapshot(previous => ({ ...previous, enabled: false, entries: [] }));
        void run(async () => { await request("configure", enabled); });
      }} />{t("networkDiagnosticsRecordNetworkLogsOnThisDevice")}</label>
    <p class="description">{t("networkDiagnosticsThisSettingStaysOnThisDeviceLogsAre")}</p>
    {snapshot.enabled && <>
      <div class="network-diagnostics-filters">
        <label>{t("networkDiagnosticsType")}<select value={kind} onChange={event => setKind(event.currentTarget.value)}>
          <option value="">{t("networkDiagnosticsAll")}</option><option value="p2p">P2P</option><option value="wire">{t("networkDiagnosticsWire")}</option><option value="status">{t("networkDiagnosticsConnectionStatus")}</option><option value="http">HTTP</option><option value="ai">AI</option>
        </select></label>
        <label>{t("networkDiagnosticsSeverity")}<select value={level} onChange={event => setLevel(event.currentTarget.value)}>
          <option value="">{t("networkDiagnosticsAll")}</option><option value="info">{t("networkDiagnosticsInfo")}</option><option value="warn">{t("networkDiagnosticsWarning")}</option><option value="error">{t("vaultErrorStatus")}</option>
        </select></label>
      </div>
      <p class="description" id="network-diagnostics-export-help">{t("networkDiagnosticsCopiedAndExportedLogsRedactTokensAPIKeys")}</p>
      <div class="actions" aria-describedby="network-diagnostics-export-help">
        <button type="button" disabled={busy} onClick={() => void run(async () => { await request("snapshot"); })}>{t("networkDiagnosticsRefresh")}</button>
        <button class="icon-label motion-press" type="button" disabled={busy} onClick={() => void run(async () => { await navigator.clipboard.writeText(await exportText()); copyFeedback.show(); setNotice(t("networkDiagnosticsNetworkLogsCopied")); })}><MotionIcon icon={copyFeedback.icon} />{t("networkDiagnosticsCopy")}</button>
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          const url = URL.createObjectURL(new Blob([await exportText()], { type: "application/json" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = "tc-jukebox-network-log.json";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          setNotice(t("networkDiagnosticsNetworkLogsSavedToAFile"));
        })}>{t("networkDiagnosticsSaveToFile")}</button>
        <button type="button" disabled={busy} onClick={() => void run(async () => { await request("clear"); setNotice(t("networkDiagnosticsNetworkLogsCleared")); })}>{t("networkDiagnosticsClear")}</button>
      </div>
      <p class="description">{rows.length} / {snapshot.entries.length}{t("networkDiagnosticsEntriesConnection")}{snapshot.network}</p>
      <div class="network-diagnostics-table" tabIndex={0} role="region" aria-label={t("networkDiagnosticsNetworkLogEntries")}>
        <table><thead><tr><th scope="col">{t("networkDiagnosticsTime")}</th><th scope="col">{t("networkDiagnosticsOrigin")}</th><th scope="col">{t("networkDiagnosticsTypeSeverity")}</th><th scope="col">{t("networkDiagnosticsMessage")}</th></tr></thead>
          <tbody>{rows.map((entry, index) => <LogRow key={`${entry.time}-${entry.source}-${index}`} entry={entry} />)}</tbody>
        </table>
        {!rows.length && <p class="description">{t("networkDiagnosticsNoMatchingLogsSelectRefreshToLoadThe")}</p>}
      </div>
    </>}
    {notice && <p role="status" class="description">{notice}</p>}
  </section>;
}

function LogRow({ entry }: { entry: NetworkDiagnosticEntry }) {
  return <tr><td><time dateTime={new Date(entry.time).toISOString()}>{new Date(entry.time).toLocaleTimeString(localizedLanguage())}</time></td>
    <td>{entry.source}</td><td>{entry.kind} / {entry.level}</td><td><code>{JSON.stringify(entry.details)}</code></td></tr>;
}
