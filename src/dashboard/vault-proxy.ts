import { localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { connectVaultController } from "@tik-choco/mistvault";
import type { VaultChannel, VaultMode, VaultView } from "@tik-choco/mistvault";
import { VAULT_CHANNEL_NAME, broadcastVaultChannel } from "../shared/vault-channel";

const DEFAULT_VIEW: VaultView = {
  mode: "off", appEnabled: false, room: "", autoRoom: "", hasCode: false,
  status: "off", savedAt: 0, restoredAt: 0, lastSeq: 0,
  parts: { stored: 0, pending: 0, omitted: 0 },
};

const VALID_MODES = new Set(["auto", "custom", "off"]);
const VALID_STATUSES = new Set([
  "off", "searching", "noProvider", "restoring", "saving", "saved", "restored", "upToDate", "error",
]);
const CONNECTION_RPC_ERRORS = new Set([
  "Vault RPC timed out",
  "Invalid vault RPC response",
  "Unknown vault RPC method",
  "Invalid vault RPC arguments",
]);

function isVaultView(value: unknown): value is VaultView {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const parts = v.parts as Record<string, unknown> | undefined;
  return VALID_MODES.has(v.mode as string)
    && typeof v.appEnabled === "boolean"
    && typeof v.room === "string"
    && typeof v.autoRoom === "string"
    && typeof v.hasCode === "boolean"
    && VALID_STATUSES.has(v.status as string)
    && (v.error === undefined || typeof v.error === "string")
    && typeof v.savedAt === "number" && Number.isFinite(v.savedAt)
    && typeof v.restoredAt === "number" && Number.isFinite(v.restoredAt)
    && typeof v.lastSeq === "number" && Number.isFinite(v.lastSeq)
    && Boolean(parts) && typeof parts === "object" && !Array.isArray(parts)
    && typeof parts!.stored === "number" && Number.isFinite(parts!.stored)
    && typeof parts!.pending === "number" && Number.isFinite(parts!.pending)
    && typeof parts!.omitted === "number" && Number.isFinite(parts!.omitted)
    && (v.hasParts === undefined || typeof v.hasParts === "boolean");
}

type RefreshWaiter = {
  requestId: string;
  resolve(view: VaultView): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

/** Connects dashboard vault controls directly to offscreen over extension BroadcastChannel. */
export function createVaultProxy(
  openChannel = (name: string): BroadcastChannel => new BroadcastChannel(name),
  options?: { timeoutMs?: number },
) {
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const refreshPrefix = crypto.randomUUID();
  let channel: BroadcastChannel | undefined;
  let rawChannel: VaultChannel | undefined;
  let remote: ReturnType<typeof connectVaultController> | undefined;
  let unbindRemote: (() => void) | undefined;
  let unbindWatch: (() => void) | undefined;
  let view: VaultView = DEFAULT_VIEW;
  let disposed = false;
  const subscribers = new Set<(value: VaultView) => void>();
  let activeWaiter: RefreshWaiter | undefined;
  let activePromise: Promise<VaultView> | undefined;
  let inFlightSubscribeId: string | undefined;
  let refreshSequence = 0;

  function resolveWaiter(next: VaultView) {
    if (!activeWaiter) return;
    const waiter = activeWaiter;
    activeWaiter = undefined;
    activePromise = undefined;
    clearTimeout(waiter.timer);
    waiter.resolve(next);
  }

  function rejectWaiter(error: Error, requestId?: string) {
    if (!activeWaiter) return;
    if (requestId && activeWaiter.requestId !== requestId) return;
    const waiter = activeWaiter;
    activeWaiter = undefined;
    activePromise = undefined;
    clearTimeout(waiter.timer);
    waiter.reject(error);
  }

  const update = (next: VaultView) => {
    if (disposed) return;
    view = next;
    subscribers.forEach(callback => callback(view));
    resolveWaiter(next);
  };

  function mapError(error: unknown): Error {
    if (disposed) return new Error(t("vaultErrorClosed"));
    if (error instanceof Error) {
      if (error.message === "Vault controller disposed") return new Error(t("vaultErrorClosed"));
      if (CONNECTION_RPC_ERRORS.has(error.message)) return new Error(t("vaultErrorConnection"));
      return new Error(formatAppError(error, "vaultErrorConnection"));
    }
    return new Error(t("vaultErrorConnection"));
  }

  function ensureConnected() {
    if (disposed) throw new Error(t("vaultErrorClosed"));
    if (remote && rawChannel) return { remote, rawChannel };
    channel = openChannel(VAULT_CHANNEL_NAME);
    const raw = broadcastVaultChannel(channel);
    rawChannel = raw;
    let capturingInitial = true;
    const trackedChannel: VaultChannel = {
      send(message) {
        if (capturingInitial && message && typeof message === "object") {
          const req = message as { type?: unknown; method?: unknown; id?: unknown };
          if (req.type === "request" && req.method === "getView" && typeof req.id === "string") {
            inFlightSubscribeId = req.id;
          }
        }
        raw.send(message);
      },
      onMessage(cb) { return raw.onMessage(cb); },
    };
    unbindWatch = raw.onMessage(message => {
      if (disposed || !message || typeof message !== "object") return;
      const msg = message as {
        mistvault?: unknown; type?: unknown; id?: unknown; ok?: unknown; result?: unknown; error?: unknown;
      };
      if (msg.mistvault !== "vault-rpc" || msg.type !== "response" || typeof msg.id !== "string") return;
      if (msg.id === inFlightSubscribeId) inFlightSubscribeId = undefined;
      if (activeWaiter?.requestId !== msg.id) return;
      if (msg.ok === true && isVaultView(msg.result)) {
        update(msg.result);
      } else {
        const detail = msg.ok === false && typeof msg.error === "string" && msg.error && !CONNECTION_RPC_ERRORS.has(msg.error)
          ? formatAppError(msg.error, "vaultErrorConnection") : t("vaultErrorConnection");
        rejectWaiter(new Error(detail), msg.id);
      }
    });
    remote = connectVaultController(trackedChannel, { timeoutMs });
    unbindRemote = remote.subscribe(update);
    capturingInitial = false;
    return { remote, rawChannel };
  }

  function startRefreshWaiter(requestId: string): Promise<VaultView> {
    let resolve!: (v: VaultView) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<VaultView>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    activePromise = promise;
    const timer = setTimeout(() => rejectWaiter(new Error(t("vaultErrorConnection")), requestId), timeoutMs);
    activeWaiter = { requestId, resolve, reject, timer };
    return promise;
  }

  function refresh(): Promise<void> {
    if (disposed) return Promise.reject(new Error(t("vaultErrorClosed")));
    if (activePromise) return activePromise.then(() => undefined);
    const { rawChannel: raw } = ensureConnected();
    if (inFlightSubscribeId !== undefined) {
      const pendingId = inFlightSubscribeId;
      inFlightSubscribeId = undefined;
      return startRefreshWaiter(pendingId).then(() => undefined);
    }
    const id = `${refreshPrefix}:${++refreshSequence}`;
    const promise = startRefreshWaiter(id);
    try {
      raw.send({ mistvault: "vault-rpc", type: "request", id, method: "getView", args: [] });
    } catch (error) {
      rejectWaiter(mapError(error), id);
    }
    return promise.then(() => undefined);
  }

  async function call<T>(fn: (controller: ReturnType<typeof connectVaultController>) => T | Promise<T>): Promise<T> {
    const { remote: controller } = ensureConnected();
    try {
      return await fn(controller);
    } catch (error) {
      throw mapError(error);
    }
  }

  return {
    getView: () => view,
    subscribe(callback: (next: VaultView) => void) {
      subscribers.add(callback);
      if (!disposed) ensureConnected();
      return () => { subscribers.delete(callback); };
    },
    refresh,
    enable: () => call(c => c.enable()),
    disable: () => call(c => c.disable()),
    setAppEnabled: (on: boolean) => call(c => c.setAppEnabled(on)),
    configure: (mode: VaultMode, room?: string) => call(c => room === undefined ? c.configure(mode) : c.configure(mode, room)),
    importCode: (code: string) => call(c => c.importCode(code)),
    revealCode: () => call(c => c.revealCode()),
    saveNow: () => call(c => c.saveNow()),
    restoreNow: () => call(c => c.restoreNow()),
    dispose() {
      disposed = true;
      rejectWaiter(new Error(t("vaultErrorClosed")));
      subscribers.clear();
      unbindRemote?.();
      unbindRemote = undefined;
      unbindWatch?.();
      unbindWatch = undefined;
      remote?.dispose();
      remote = undefined;
      channel?.close();
      channel = undefined;
      rawChannel = undefined;
    },
  };
}

export type VaultProxy = ReturnType<typeof createVaultProxy>;
