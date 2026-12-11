import { useEffect, useId, useState } from "preact/hooks";
import type { Consent, GlobalMode } from "../shared/consent";
import type { DashboardRequest } from "../shared/messages";
import { localizedMessage as t } from "../shared/localized-message";
import { isSpotifyEnabled } from "../shared/spotify-config";

type Request = Omit<Extract<DashboardRequest, { type: "consent-update" }>, "target">;
type Props = { consent?: Consent; pending: boolean; send: (request: Request, success?: string) => Promise<boolean>; compact?: boolean };

export function ConsentPanel({ consent, pending, send, compact = false }: Props) {
  const [global, setGlobal] = useState<GlobalMode | "">(consent?.global ?? "");
  const [autoImport, setAutoImport] = useState(consent?.autoImport ?? false);
  const [shareLibrary, setShareLibrary] = useState<"all" | "selected" | "">("");
  const helpId = useId();
  const globalDescriptionId = useId();
  const autoImportId = useId();
  useEffect(() => {
    setGlobal(consent?.global ?? "");
    setAutoImport(consent?.autoImport ?? false);
    setShareLibrary("");
  }, [consent?.decidedAt, consent?.global, consent?.autoImport]);
  const needsLibraryChoice = global === "share" && consent?.global !== "share";
  const submitHelp = pending ? t("onboardingWait") : !global ? t("onboardingChooseGlobal") : needsLibraryChoice && !shareLibrary ? t("onboardingChooseLibrary") : "";
  return <form class="panel settings-panel consent-panel" onSubmit={async event => {
    event.preventDefault();
    if (!global || (needsLibraryChoice && !shareLibrary)) return;
    await send({ type: "consent-update", global, autoImport, allSites: false, ...(needsLibraryChoice && shareLibrary ? { shareLibrary } : {}) }, t("onboardingSaved"));
  }}>
    {!compact && <h2>{consent ? t("onboardingPrivacyHeading") : t("onboardingWelcome")}</h2>}
    {!consent && <p>{t("onboardingIntro")}</p>}
    <fieldset disabled={pending} aria-describedby={consent ? undefined : `${globalDescriptionId}-playback`}>
      <legend>{t("onboardingGlobalHeading")}</legend>
      {!consent && <p id={`${globalDescriptionId}-playback`}>{t("onboardingPlaybackIntro")}</p>}
      <label class="check"><input type="radio" name={compact ? "quick-global" : "global"} value="off" aria-describedby={`${globalDescriptionId}-off`} checked={global === "off"} onChange={() => setGlobal("off")} />{t("onboardingOff")}</label>
      <p id={`${globalDescriptionId}-off`} class="description">{t("onboardingOffDescription")}</p>
      <label class="check"><input type="radio" name={compact ? "quick-global" : "global"} value="receive" aria-describedby={`${globalDescriptionId}-receive`} checked={global === "receive"} onChange={() => setGlobal("receive")} />{t("onboardingReceive")}</label>
      <p id={`${globalDescriptionId}-receive`} class="description">{t("onboardingReceiveDescription")}</p>
      <label class="check"><input type="radio" name={compact ? "quick-global" : "global"} value="share" aria-describedby={`${globalDescriptionId}-share ${globalDescriptionId}-risks`} checked={global === "share"} onChange={() => setGlobal("share")} />{t("onboardingShare")}</label>
      <p id={`${globalDescriptionId}-share`} class="description">{t("onboardingShareDescription")}</p>
      <p id={`${globalDescriptionId}-risks`} class="description">{t("onboardingShareRisks")}</p>
      {needsLibraryChoice && <fieldset><legend>{t("onboardingLibraryHeading")}</legend>
        <label class="check"><input type="radio" name={compact ? "quick-library-share" : "library-share"} checked={shareLibrary === "all"} onChange={() => setShareLibrary("all")} />{t("onboardingLibraryAll")}</label>
        <label class="check"><input type="radio" name={compact ? "quick-library-share" : "library-share"} checked={shareLibrary === "selected"} onChange={() => setShareLibrary("selected")} />{t("onboardingLibrarySelected")}</label>
      </fieldset>}
      <label class="toggle-row"><input type="checkbox" role="switch" aria-describedby={autoImportId} checked={autoImport} onChange={event => setAutoImport(event.currentTarget.checked)} />{t("onboardingAutoImport")}</label>
      <p id={autoImportId} class="description">{t(isSpotifyEnabled() ? "onboardingAutoImportDescription" : "onboardingAutoImportDescriptionNoSpotify")}</p>
    </fieldset>
    <a href="https://github.com/tik-choco/tc-jukebox/blob/develop/PRIVACY.md" target="_blank" rel="noreferrer">{t("onboardingPrivacyPolicy")}</a>
    {submitHelp && <p id={helpId} class="description">{submitHelp}</p>}
    <button type="submit" class="filled" disabled={Boolean(submitHelp)} aria-describedby={submitHelp ? helpId : undefined}>{consent ? t("onboardingSave") : t("onboardingStart")}</button>
  </form>;
}
