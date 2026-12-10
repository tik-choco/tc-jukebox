import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { VAULT_SETTING_FIELDS } from "../shared/vault-settings-fields";
import { createVaultProxy } from "./vault-proxy";
import type { VaultProxy } from "./vault-proxy";

const statusLabels = {
  off: t("playerControlsOff"), searching: t("vaultSettingsFindingStorage"), noProvider: t("vaultSettingsStorageUnavailable"),
  restoring: t("vaultSettingsRestoring"), saving: t("vaultSettingsSaving"), saved: t("vaultSettingsSaved"), restored: t("vaultSettingsRestored"),
  upToDate: t("vaultSettingsUpToDate"),
};

export function VaultSettingsPanel({ active = true }: { active?: boolean; children?: preact.ComponentChildren }) {
  const [proxy] = useState<VaultProxy>(() => createVaultProxy());
  const [view, setView] = useState(proxy.getView);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [room, setRoom] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [revealed, setRevealed] = useState<string | null>(null);
  const revealedInput = useRef<HTMLInputElement>(null);
  const importedInput = useRef<HTMLInputElement>(null);
  const secretGeneration = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const hideRevealed = useCallback(() => {
    secretGeneration.current += 1;
    if (revealedInput.current) revealedInput.current.value = "";
    setRevealed(null);
  }, []);
  const clearSecrets = useCallback(() => {
    hideRevealed();
    if (importedInput.current) importedInput.current.value = "";
    setCodeInput("");
  }, [hideRevealed]);
  useEffect(() => { if (!active) hideRevealed(); }, [active, hideRevealed]);
  useEffect(() => {
    const visibilityChanged = () => { if (document.visibilityState === "hidden") clearSecrets(); };
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", clearSecrets);
    return () => {
      clearSecrets();
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", clearSecrets);
    };
  }, [clearSecrets]);
  useEffect(() => {
    if (!revealed) return;
    const timeout = setTimeout(clearSecrets, 60_000);
    return () => clearTimeout(timeout);
  }, [revealed, clearSecrets]);
  useEffect(() => {
    const unsubscribe = proxy.subscribe(setView);
    void proxy.refresh().catch(error => setMessage(formatAppError(error, "vaultErrorLoad")));
    return () => { unsubscribe(); proxy.dispose(); };
  }, [proxy]);
  useEffect(() => setRoom(view.room), [view.room]);
  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    setMessage("");
    try { await action(); }
    catch (error) { setMessage(formatAppError(error, "vaultErrorOperation")); }
    finally { setPending(false); }
  };
  const enabled = view.mode !== "off";
  const busy = pending || view.status === "saving" || view.status === "restoring";
  return <section class="panel settings-panel" aria-labelledby="vault-heading">
    <h2 id="vault-heading">{t("vaultSettingsBackupAndSyncMistvault")}</h2>
    <label class="toggle-row"><input type="checkbox" role="switch" checked={enabled} disabled={busy} aria-describedby={busy ? "vault-status" : undefined} onChange={() => {
      clearSecrets();
      void run(() => enabled ? proxy.disable() : proxy.enable());
    }} />{t("vaultSettingsEnableEncryptedBackupAndSync")}</label>
    <label class="toggle-row"><input type="checkbox" role="switch" checked={view.appEnabled} disabled={!enabled || busy} aria-describedby={!enabled ? "vault-disabled" : busy ? "vault-status" : undefined} onChange={event => {
      const checked = event.currentTarget.checked;
      void run(() => proxy.setAppEnabled(checked));
    }} />{t("vaultSettingsSaveTCJukeboxData")}</label>
    {!enabled && <p id="vault-disabled" class="description">{t("vaultSettingsEnableEncryptedBackupAndSyncToSaveYour")}</p>}
    <p id="vault-status" role="status" class="description">{message || (view.error ? view.error.split("\n").map(line => formatAppError(line, "vaultErrorStatus")).join("\n") : "") || (pending && view.status !== "saving" && view.status !== "restoring" ? t("vaultSettingsProcessingVault") : view.status === "error" ? t("vaultErrorStatus") : statusLabels[view.status])}</p>
    {enabled && <>
      <details><summary>{t("vaultSettingsStorageRoomSettings")}</summary><form onSubmit={event => {
        event.preventDefault();
        void run(async () => { if (!await proxy.configure("custom", room)) throw new Error(t("vaultErrorRoom")); });
      }}>
        <label>{t("vaultSettingsStorageRoom")}<input value={room} onInput={event => setRoom(event.currentTarget.value)} autoComplete="off" spellcheck={false} /></label>
        <div class="actions"><button disabled={busy}>{t("vaultSettingsUseASpecificRoom")}</button><button type="button" disabled={busy} onClick={() => void run(() => proxy.configure("auto"))}>{t("vaultSettingsUseAnAutomaticRoom")}</button></div>
      </form>
      <p class="description">{t("vaultSettingsCurrentRoom")}<code>{view.room || view.autoRoom || t("vaultSettingsPreparing")}</code></p>
      <p class="description">{t("vaultSettingsRegisterTheRoomShownInStorageDistributedVault")}<code>mistl escrow rooms add &lt;room&gt;</code>{t("vaultSettingsThenRestartMistl")}</p></details>
      {!view.appEnabled && <p class="description" id="vault-app-disabled">{t("vaultSettingsEnableTCJukeboxDataStorageToSaveOr")}</p>}
      <div class="actions"><button class="filled" disabled={busy || !view.appEnabled} aria-describedby={!view.appEnabled ? "vault-app-disabled" : "vault-status"} onClick={() => void run(() => proxy.saveNow())}>{view.status === "saving" ? t("vaultSettingsSaving2") : t("vaultSettingsSaveNow")}</button><button disabled={busy || !view.appEnabled} aria-describedby={!view.appEnabled ? "vault-app-disabled" : "vault-status"} onClick={() => void run(() => proxy.restoreNow())}>{view.status === "restoring" ? t("vaultSettingsRestoringAndSyncing") : t("vaultSettingsRestoreAndSyncNow")}</button></div>
      <p class="description">{t("vaultSettingsAttachments")}{view.parts.stored}{t("vaultSettingsSaved2")}{view.parts.pending}{t("vaultSettingsPending")}{view.parts.omitted}{t("vaultSettingsSkipped")}</p>
    </>}
    <details onToggle={event => { if (!event.currentTarget.open) clearSecrets(); }}><summary>{t("vaultSettingsVaultCode")}</summary>
    <p id="vault-code-help" class="description">{t("vaultSettingsAnyoneWithTheCodeCanReadAndWrite")}{!view.hasCode && t("vaultSettingsNoCodeYet")}</p>
    <div class="actions"><button disabled={busy || !view.hasCode} aria-describedby="vault-code-help" onClick={() => {
      if (revealed) { clearSecrets(); return; }
      const generation = secretGeneration.current;
      void run(async () => {
        const code = await proxy.revealCode();
        if (activeRef.current && generation === secretGeneration.current && document.visibilityState !== "hidden") setRevealed(code);
      });
    }}>{revealed ? t("vaultSettingsHideCode") : t("vaultSettingsShowCode")}</button></div>
    {revealed && <label>{t("vaultSettingsVaultCode")}<input ref={revealedInput} readOnly value={revealed} autoComplete="off" spellcheck={false} onFocus={event => event.currentTarget.select()} /></label>}
    <form onSubmit={event => {
      event.preventDefault();
      const code = codeInput.trim();
      clearSecrets();
      void run(async () => { if (!await proxy.importCode(code)) throw new Error(t("vaultErrorCode")); });
    }}>
      <label>{t("vaultSettingsVaultCodeFromAnotherDevice")}<input ref={importedInput} type="password" value={codeInput} onInput={event => setCodeInput(event.currentTarget.value)} autoComplete="off" spellcheck={false} /></label>
      <button disabled={busy || !codeInput.trim()}>{t("vaultSettingsLoadCode")}</button>
    </form></details>
    <details><summary>{t("vaultSettingsWhatGetsBackedUp")}</summary>
      <p class="description">{t("vaultSettingsIncludedInBackup")}</p><ul><li>{t("vaultSettingsTracksLikesAndDislikesPlayAndSkipCounts")}</li><li>{t("vaultSettingsPlaylistsAndMixes")}</li><li>{new Intl.ListFormat(localizedLanguage(), { style: "long", type: "conjunction" }).format(VAULT_SETTING_FIELDS.map(field => field.label))}</li><li>{t("vaultSettingsAttachmentsForGeneratedAudioInTheFuture")}</li></ul>
      <p class="description">{t("vaultSettingsExcludedFromBackup")}</p><ul><li>{t("vaultSettingsDIDPrivateKeysFriendKeysAndInvitationSecrets")}</li><li>{t("vaultSettingsAIAPIKeysAndEndpointsAndSpotifyTokens")}</li><li>{t("vaultSettingsDisplayNameVolumeMiniPlayerPositionCachePeer")}</li></ul>
    </details>
  </section>;
}
