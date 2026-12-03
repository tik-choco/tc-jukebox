import { localizedMessage as t } from "./localized-message";
import { useEffect, useId, useState } from "preact/hooks";
import { getBuiltInSpotifyClientId } from "./spotify-config";

type SpotifyCommand =
  | { type: "settings-update"; settings: { spotifyClientId: string } }
  | { type: "spotify-connect" | "spotify-disconnect" | "spotify-import" };

interface Props {
  clientId: string;
  connected: boolean;
  displayName?: string;
  error?: string;
  pending: boolean;
  consentPending: boolean;
  consentSettingsHref?: string;
  send: (command: SpotifyCommand, success?: string) => Promise<boolean>;
}

export function SpotifySettings({ clientId, connected, displayName, error, pending, consentPending, consentSettingsHref, send }: Props) {
  const builtIn = getBuiltInSpotifyClientId();
  const [custom, setCustom] = useState(Boolean(clientId) || !builtIn);
  const [draft, setDraft] = useState(clientId);
  const [copyStatus, setCopyStatus] = useState("");
  const helpId = useId();
  useEffect(() => {
    setDraft(clientId);
    setCustom(Boolean(clientId) || !builtIn);
  }, [clientId, builtIn]);
  const redirect = chrome.identity?.getRedirectURL("spotify") ?? "";
  const selected = custom ? draft.trim() : "";
  const valid = custom ? /^[0-9a-f]{32}$/i.test(selected) : Boolean(builtIn);
  const canSave = selected === "" || valid;
  const unavailable = pending ? t("spotifySettingsProcessingSpotifyRequest") : consentPending ? t("spotifySettingsSaveYourSharingAndPrivacySettingsFirst") : !connected && !valid ? t("spotifySettingsEnterYourSpotifyClientIDInAdvancedSettings") : "";
  const save = () => send({ type: "settings-update", settings: { spotifyClientId: selected } }, t("spotifySettingsSpotifySettingsSaved"));
  const login = async () => {
    if (selected !== clientId && !await save()) return;
    await send({ type: "spotify-connect" }, t("spotifySettingsSignedInToSpotify"));
  };
  return <section class="panel settings-panel spotify-settings" aria-label={t("spotifySettingsConnectSpotifyAccount")}>
    <h2>{t("spotifySettingsConnectSpotifyAccount")}</h2>
    <p class="description">{t("spotifySettingsImportYourTopTracksFromSpotify")}</p>
    {connected ? <>
      <p role="status">{t("spotifySettingsSignedIn")}{displayName ? ` (${displayName})` : ""}</p>
      <div class="actions">
        <button disabled={pending} onClick={() => void send({ type: "spotify-disconnect" }, t("spotifySettingsSignedOutOfSpotify"))}>{t("spotifySettingsSignOut")}</button>
        <button class="filled" disabled={pending || consentPending} aria-describedby={unavailable ? helpId : undefined} onClick={() => void send({ type: "spotify-import" }, t("spotifySettingsImportedYourTopSpotifyTracks"))}>{t("spotifySettingsImportTop50Tracks")}</button>
      </div>
    </> : <button class="filled" disabled={pending || consentPending || !valid} aria-describedby={unavailable ? helpId : undefined} onClick={() => void login()}>{t("spotifySettingsSignInWithSpotify")}</button>}
    {unavailable && <p id={helpId} class="description">{!pending && consentPending && consentSettingsHref ? <>{t("spotifySettingsSaveYour")}<a href={consentSettingsHref}>{t("spotifySettingsSharingAndPrivacySettings")}</a>{t("spotifySettingsFirst")}</> : unavailable}</p>}
    {error && <p role="alert">{error}</p>}
    <p class="description">{t("spotifySettingsTrialModeIsLimitedToRegisteredUsersPublic")}</p>
    <details class="spotify-details">
      <summary>{t("spotifySettingsAdvancedSettingsUseYourOwnSpotifyApp")}</summary>
      {builtIn && <label class="toggle-row"><input type="checkbox" role="switch" checked={custom} disabled={pending} onChange={event => {
        const checked = event.currentTarget.checked;
        if (checked) setCustom(true);
        else {
          event.currentTarget.checked = custom;
          void send({ type: "settings-update", settings: { spotifyClientId: "" } }, t("spotifySettingsSwitchedToTheBuiltInSpotifyApp")).then(saved => {
            if (saved) { setCustom(false); setDraft(""); }
          });
        }
      }} />{t("spotifySettingsUseYourOwnSpotifyClientID")}</label>}
      {custom && <>
        <label>Spotify Client ID<input value={draft} disabled={pending} onInput={event => setDraft(event.currentTarget.value)} autoComplete="off" spellcheck={false} /></label>
        <p class="description">{t("spotifySettingsEnter32HexadecimalCharactersSwitchingAppsClearsSign")}</p>
        <label>{t("spotifySettingsRedirectURI")}<input readOnly value={redirect} onFocus={event => event.currentTarget.select()} /></label>
        <div class="actions">
          <button disabled={pending || !canSave} onClick={() => void save()}>{t("spotifySettingsSaveSpotifySettings")}</button>
          <button onClick={async () => {
            try {
              await navigator.clipboard.writeText(redirect);
              setCopyStatus(t("friendsCopied"));
            } catch { setCopyStatus(t("spotifySettingsSelectTheURIToCopyItManually")); }
          }}>{t("spotifySettingsCopyURI")}</button>
        </div>
        {copyStatus && <p role="status" class="description">{copyStatus}</p>}
      </>}
    </details>
  </section>;
}
