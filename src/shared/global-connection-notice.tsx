import { useEffect, useState } from "preact/hooks";
import type { Consent } from "./consent";
import { GLOBAL_CONNECTION_TIMEOUT_MS, globalConnectionState } from "./global-connection";
import type { GlobalConnectionState } from "./global-connection";
import { localizedMessage as t } from "./localized-message";
import type { NetworkStatus } from "./messages";

export function useGlobalConnection(
  consent: Consent | undefined,
  network: NetworkStatus,
  connectingSince?: number,
): GlobalConnectionState {
  const [, update] = useState(0);
  const startedAt = connectingSince ?? consent?.decidedAt;
  const state = globalConnectionState(consent, network, startedAt, Date.now());
  useEffect(() => {
    if (state !== "connecting" || startedAt === undefined) return;
    const timer = setTimeout(() => update(value => value + 1),
      Math.max(0, startedAt + GLOBAL_CONNECTION_TIMEOUT_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [state, startedAt]);
  return state;
}

export function GlobalConnectionNotice({ state, pending, onRetry }: {
  state: GlobalConnectionState;
  pending: boolean;
  onRetry: () => void;
}) {
  if (state !== "connecting" && state !== "failed-or-stalled") return null;
  const failed = state === "failed-or-stalled";
  const brave = Boolean((navigator as Navigator & { brave?: unknown }).brave);
  return <div class="global-connection-notice">
    <div role="status">
      <p>{t(failed ? "globalConnectionFailed" : "globalConnectionConnecting")}</p>
      {failed && <p>{t("globalConnectionNetworkCause")}</p>}
      {failed && <p>{t("globalConnectionNetworkHint")}</p>}
      {failed && brave && <p>{t("globalConnectionBraveHint")}</p>}
    </div>
    {failed && <button type="button" class="tonal" disabled={pending} onClick={onRetry}>{t("globalConnectionRetry")}</button>}
  </div>;
}
