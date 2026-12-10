import { localizedMessage as t } from "../shared/localized-message";
import { createVault, exposeVaultController } from "@tik-choco/mistvault";
import type { VaultController } from "@tik-choco/mistvault";
import { createVaultAdapter } from "./vault-adapter";
import { createVaultTransport } from "./vault-transport";
import { subscribeVaultChanges } from "./vault-changes";
import { JUKEBOX_ROOM_ID } from "../core/constants";
import { VAULT_CHANNEL_NAME, broadcastVaultChannel } from "../shared/vault-channel";
import { createPrivateStorage } from "./private-storage";
import { subscribeAiSongBackup } from "./ai-song-backup";
import { createSmartVaultRuntime } from "./smart-vault";

/** Exposes vault operations over an extension-only BroadcastChannel so secrets bypass the service worker. */
export function createVaultRuntime(
  ensureReady: () => Promise<void>,
  persistence = createPrivateStorage(localStorage),
  openChannel = (name: string): BroadcastChannel => new BroadcastChannel(name),
) {
  const { adapter, changed, latestSnapshot } = createVaultAdapter(persistence.isCurrent);
  const controller = createVault({
    adapter, storage: persistence.storage, transport: () => createVaultTransport(ensureReady),
    poll: { whenHidden: true },
  });
  let smart: ReturnType<typeof createSmartVaultRuntime> | undefined;
  let stopChanges: (() => void) | undefined;
  let stopSongBackup: (() => void) | undefined;
  let channel: BroadcastChannel | undefined;
  let stopExpose: (() => void) | undefined;

  const cleanup = () => {
    stopExpose?.();
    stopExpose = undefined;
    channel?.close();
    channel = undefined;
    smart?.dispose();
    smart = undefined;
    stopChanges?.();
    stopChanges = undefined;
    stopSongBackup?.();
    stopSongBackup = undefined;
    controller.dispose();
  };

  try {
    smart = createSmartVaultRuntime(controller, persistence.storage, ensureReady, persistence.isCurrent);
    stopChanges = subscribeVaultChanges(controller, changed);
    stopSongBackup = subscribeAiSongBackup(controller, persistence.storage, () => latestSnapshot?.(),
      id => adapter.parts?.has(id) ?? Promise.resolve(false));

    const getView = () => {
      const view = controller.getView();
      const smartView = smart!.controller.getView();
      if (view.mode === "off" || !view.appEnabled || smartView.mode === "off" || !smartView.appEnabled || smartView.status !== "error") return view;
      return { ...view, status: view.status === "saving" || view.status === "restoring" ? view.status : "error" as const,
        error: [view.error, smartView.error].filter(Boolean).join("\n") || undefined };
    };
    const guardCurrent = () => {
      if (!persistence.isCurrent()) throw new Error(t("vaultErrorRefresh"));
    };
    const exposed: VaultController = {
      getView,
      subscribe(listener) {
        const stopMain = controller.subscribe(() => listener(getView()));
        const stopSmart = smart!.controller.subscribe(() => listener(getView()));
        return () => { stopMain(); stopSmart(); };
      },
      enable() { guardCurrent(); controller.enable(); },
      disable() { guardCurrent(); controller.disable(); },
      setAppEnabled(on) { guardCurrent(); controller.setAppEnabled(on); },
      configure(mode, room) {
        guardCurrent();
        if (room !== undefined && (room.length > 256 || mode === "custom" && room === JUKEBOX_ROOM_ID)) {
          return false;
        }
        return controller.configure(mode, room);
      },
      importCode(code) {
        guardCurrent();
        if (code.length > 256) return false;
        return controller.importCode(code);
      },
      revealCode() { guardCurrent(); return controller.revealCode(); },
      async saveNow() { guardCurrent(); await controller.saveNow(); await smart!.controller.saveNow(); },
      async restoreNow() { guardCurrent(); await controller.restoreNow(); await smart!.controller.restoreNow(); },
      dispose() {},
    };
    channel = openChannel(VAULT_CHANNEL_NAME);
    stopExpose = exposeVaultController(exposed, broadcastVaultChannel(channel));
  } catch (error) {
    cleanup();
    throw error;
  }

  return {
    controller,
    dispose() {
      persistence.invalidate();
      cleanup();
    },
  };
}
