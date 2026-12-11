import { AppError } from "../shared/app-error";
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
import { createRadioVaultRuntime } from "./radio-vault";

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
  let radio: ReturnType<typeof createRadioVaultRuntime> | undefined;
  /** Separate apps that follow the main vault: smart playlists and saved radio stations. */
  const extras = () => [smart, radio].filter(extra => extra !== undefined);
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
    radio?.dispose();
    radio = undefined;
    stopChanges?.();
    stopChanges = undefined;
    stopSongBackup?.();
    stopSongBackup = undefined;
    controller.dispose();
  };

  try {
    smart = createSmartVaultRuntime(controller, persistence.storage, ensureReady, persistence.isCurrent);
    radio = createRadioVaultRuntime(controller, persistence.storage, ensureReady, persistence.isCurrent);
    stopChanges = subscribeVaultChanges(controller, changed);
    stopSongBackup = subscribeAiSongBackup(controller, persistence.storage, () => latestSnapshot?.(),
      id => adapter.parts?.has(id) ?? Promise.resolve(false));

    const getView = () => {
      const view = controller.getView();
      const failed = extras().map(extra => extra.controller.getView())
        .filter(extraView => extraView.mode !== "off" && extraView.appEnabled && extraView.status === "error");
      if (view.mode === "off" || !view.appEnabled || !failed.length) return view;
      return { ...view, status: view.status === "saving" || view.status === "restoring" ? view.status : "error" as const,
        error: [view.error, ...failed.map(extraView => extraView.error)].filter(Boolean).join("\n") || undefined };
    };
    const guardCurrent = () => {
      if (!persistence.isCurrent()) throw new AppError("vaultErrorRefresh");
    };
    const exposed: VaultController = {
      getView,
      subscribe(listener) {
        const stops = [controller, ...extras().map(extra => extra.controller)].map(source => source.subscribe(() => listener(getView())));
        return () => { for (const stop of stops) stop(); };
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
      async saveNow() { guardCurrent(); await controller.saveNow(); for (const extra of extras()) await extra.controller.saveNow(); },
      async restoreNow() { guardCurrent(); await controller.restoreNow(); for (const extra of extras()) await extra.controller.restoreNow(); },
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
