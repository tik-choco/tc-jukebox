import { localizedMessage as t } from "../shared/localized-message";
import { createVault } from "@tik-choco/mistvault";
import type { VaultController } from "@tik-choco/mistvault";
import { createVaultAdapter } from "./vault-adapter";
import { createVaultTransport } from "./vault-transport";
import { serveVaultSecrets } from "./vault-secret";
import { pollOffscreenVault } from "./vault-poll";
import { subscribeVaultChanges } from "./vault-changes";
import { JUKEBOX_ROOM_ID } from "../core/constants";
import { createPrivateStorage } from "./private-storage";
import { subscribeAiSongBackup } from "./ai-song-backup";
import { createSmartVaultRuntime } from "./smart-vault";

const COMMANDS = new Set(["getView", "enable", "disable", "setAppEnabled", "configure", "saveNow", "restoreNow"]);
type Reply = (response: { ok: boolean; value?: unknown; error?: string }) => void;

/** The secret is returned only to a direct, explicit dashboard request. */
export function createVaultRuntime(ensureReady: () => Promise<void>,
  persistence = createPrivateStorage(localStorage)) {
  const { adapter, changed, latestSnapshot } = createVaultAdapter(persistence.isCurrent);
  const controller = createVault({ adapter, storage: persistence.storage, transport: () => createVaultTransport(ensureReady) });
  const smart = createSmartVaultRuntime(controller, persistence.storage, ensureReady, persistence.isCurrent);
  const stopSecrets = serveVaultSecrets(controller);
  const stopPolling = pollOffscreenVault(controller);
  const stopChanges = subscribeVaultChanges(controller, changed);
  const stopSongBackup = subscribeAiSongBackup(controller, persistence.storage, () => latestSnapshot?.(),
    id => adapter.parts?.has(id) ?? Promise.resolve(false));
  const getView = () => {
    const view = controller.getView();
    const smartView = smart.controller.getView();
    if (view.mode === "off" || !view.appEnabled || smartView.mode === "off" || !smartView.appEnabled || smartView.status !== "error") return view;
    return { ...view, status: view.status === "saving" || view.status === "restoring" ? view.status : "error" as const,
      error: [view.error, smartView.error].filter(Boolean).join("\n") || undefined };
  };
  const publishView = () => {
    void chrome.runtime.sendMessage({ target: "dashboard", type: "vault-view", view: getView() }).catch(() => {});
  };
  const unsubscribe = controller.subscribe(publishView);
  const unsubscribeSmart = smart.controller.subscribe(publishView);
  const onMessage = (message: unknown, sender: chrome.runtime.MessageSender, reply: Reply): boolean | undefined => {
    if (!message || typeof message !== "object" || sender.id !== chrome.runtime.id) return;
    const request = message as { target?: unknown; type?: unknown; method?: unknown; args?: unknown };
    if (request.target !== "offscreen") return;
    if (request.type !== "vault-command" || sender.url !== chrome.runtime.getURL("dashboard.html")) return;
    if (typeof request.method !== "string" || !COMMANDS.has(request.method) || !Array.isArray(request.args)) {
      reply({ ok: false, error: t("vaultErrorInvalidCommand") });
      return;
    }
    const method = request.method as keyof VaultController;
    const args = request.args;
    const valid = method === "setAppEnabled" ? args.length === 1 && typeof args[0] === "boolean"
      : method === "configure" ? args.length <= 2 && ["off", "auto", "custom"].includes(args[0]) &&
        (args[1] === undefined || typeof args[1] === "string" && args[1].length <= 256) &&
        !(args[0] === "custom" && args[1] === JUKEBOX_ROOM_ID)
      : args.length === 0;
    if (!valid) { reply({ ok: false, error: t("vaultErrorInvalidInput") }); return; }
    void Promise.resolve().then(() => {
      if (!persistence.isCurrent()) throw new Error("Vault storage was cleared");
      if (method === "getView") return getView();
      const action = controller[method] as (...input: unknown[]) => unknown;
      return action.apply(controller, args);
    }).then(async value => {
      if (method === "saveNow") await smart.controller.saveNow();
      if (method === "restoreNow") await smart.controller.restoreNow();
      reply({ ok: true, value });
    }, () => reply({ ok: false, error: t("vaultErrorCommandFailed") })).catch(() => reply({ ok: false, error: t("vaultErrorCommandFailed") }));
    return true;
  };
  chrome.runtime.onMessage.addListener(onMessage);
  return {
    controller,
    dispose() {
      persistence.invalidate();
      smart.dispose();
      chrome.runtime.onMessage.removeListener(onMessage);
      stopSecrets();
      stopPolling();
      stopChanges();
      stopSongBackup();
      unsubscribe();
      unsubscribeSmart();
      controller.dispose();
    },
  };
}
