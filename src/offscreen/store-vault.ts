import { AppError } from "../shared/app-error";
import { isMessageKey } from "../shared/localized-message";
import type { MessageKey } from "../shared/localized-message";
import { createVault, loadAppState, saveAppState } from "@tik-choco/mistvault";
import type { VaultAdapter, VaultController } from "@tik-choco/mistvault";
import { createVaultTransport } from "./vault-transport";
import { subscribeVaultChanges } from "./vault-changes";

export interface StoreVaultOptions<S> {
  app: string;
  schema: string;
  snapshotType: string;
  applyType: string;
  changedEvent: string;
  parse(value: unknown): S;
  merge(local: S, remote: S): S;
  snapshotError: MessageKey;
  restoreError: MessageKey;
}
function failure(result: { errorCode?: unknown; error?: unknown } | undefined, fallback: MessageKey): AppError {
  return new AppError(isMessageKey(result?.errorCode) ? result.errorCode : isMessageKey(result?.error) ? result.error : fallback);
}
/**
 * A separate versioned vault app for one synced store. It follows the main vault's app switch and room,
 * so it runs only while the listener uses the vault.
 */
export function createStoreVaultRuntime<S>(main: VaultController, storage: Storage,
  ensureReady: () => Promise<void>, isCurrent: () => boolean, options: StoreVaultOptions<S>) {
  const listeners = new Set<() => void>();
  let revision: string | undefined;
  const adapter: VaultAdapter<S> = {
    app: options.app, schema: options.schema,
    async snapshot() {
      const result = await chrome.runtime.sendMessage({ target: "background", type: options.snapshotType });
      if (!result?.ok || typeof result.revision !== "string") throw failure(result, options.snapshotError);
      revision = result.revision;
      return options.parse(result.state);
    },
    parse: options.parse, merge: (local, remote) => options.parse(options.merge(local, remote)),
    async apply(state) {
      if (!isCurrent() || !revision) throw new AppError("vaultErrorRefresh");
      const result = await chrome.runtime.sendMessage({ target: "background", type: options.applyType, state, revision });
      if (!result?.ok) throw failure(result, options.restoreError);
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const saved = loadAppState(options.app, storage);
  const enabled = main.getView().appEnabled;
  if (saved.enabled !== enabled) saveAppState(options.app, { ...saved, enabled }, storage);
  const controller = createVault({ adapter, storage, transport: () => createVaultTransport(ensureReady), poll: { whenHidden: true } });
  const stopMain = main.subscribe(view => {
    if (controller.getView().appEnabled !== view.appEnabled) controller.setAppEnabled(view.appEnabled);
  });
  const stopChanges = subscribeVaultChanges(controller, () => { for (const listener of listeners) listener(); }, options.changedEvent);
  return {
    controller,
    dispose() { stopMain(); stopChanges(); controller.dispose(); },
  };
}
