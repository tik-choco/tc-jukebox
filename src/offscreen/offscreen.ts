import init from "@tik-choco/mistlib";
import { configureNode, currentNodeId, ensureNode, mistSignalingConfig, ensureSharedDidIdentity } from "@tik-choco/mistseed";
import type { MistNode } from "@tik-choco/mistlib-web";
import { AOI_RANGE } from "../core/constants";
import type { AiRoomRequest, OffscreenEvent, PublishMessage } from "../shared/messages";
import { OffscreenHost, deadline, retryDelay, sharedRooms } from "./host";
import { resolveRelays } from "./relays";

const notify = (event: OffscreenEvent): void => {
  const message = latest ? { ...event, nodeId: latest.nodeId } : event;
  void chrome.runtime.sendMessage(message).catch(() => {});
};
let host: OffscreenHost | undefined;
let starting = false;
let latest: PublishMessage | undefined;
let release: (() => void) | undefined;
let configured = false;
let attempt = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
let closing = false;
const boundedNodes = new WeakSet<object>();

/** Settle joins before mistseed's lease bookkeeping so timed-out leases can be retried. */
export function boundRoomJoins(node: Pick<MistNode, "joinRoomAsync" | "leaveRoom">): void {
  if (boundedNodes.has(node)) return;
  boundedNodes.add(node);
  const join = node.joinRoomAsync.bind(node);
  const generations = new Map<string, object>();
  node.joinRoomAsync = room => {
    const generation = {};
    generations.set(room, generation);
    let expired = false;
    const pending = join(room);
    void pending.then(() => {
      if (expired && generations.get(room) === generation) node.leaveRoom(room);
    }, () => {});
    return deadline(pending, 30_000).catch(error => { expired = true; throw error; });
  };
}

function scheduleStart(): void {
  if (closing || retry) return;
  retry = setTimeout(() => {
    retry = undefined;
    if (latest) void start(latest).catch(scheduleStart);
  }, retryDelay(attempt++));
}

async function start(message: PublishMessage): Promise<void> {
  if (starting || host || closing) return;
  starting = true;
  await navigator.locks.request("tc-jukebox-mist-node", { ifAvailable: true }, async lock => {
    if (!lock) {
      starting = false;
      notify({ target: "background", type: "net-status", status: "error" });
      return;
    }
    try {
      await init({ module_or_path: chrome.runtime.getURL("mistlib_wasm_bg.wasm") });
      if (closing) return;
      const relays = await resolveRelays();
      if (closing) return;
      if (!configured) {
        const { signaling } = mistSignalingConfig();
        // A fresh key prevents session restore from retaining a GLOBAL transport identity.
        configureNode({ app: "tc-jukebox", nodeIdKey: `tc-jukebox:node-id:${crypto.randomUUID()}`, config: {
          signaling: { ...signaling, mode: "nostr", nostr: {
            ...signaling.nostr, relays,
          } },
          aoiRange: AOI_RANGE,
        }, onReady: boundRoomJoins });
        configured = true;
      }
      const node = await ensureNode();
      if (closing) return;
      // Shared storage replicates blobs. Keep the private identity in the extension
      // origin's localStorage mirror until an encrypted backend is available.
      void ensureSharedDidIdentity({ app: "tc-jukebox" }).then(({ did }) => {
        if (!closing) notify({ target: "background", type: "offscreen-identity", did });
      }).catch(() => {});
      host = new OffscreenHost(node, notify, sharedRooms, currentNodeId());
      attempt = 0;
      host.publish(latest ?? message);
      void host.start();
      await new Promise<void>(resolve => { release = resolve; });
    } catch {
      notify({ target: "background", type: "net-status", status: "error" });
      scheduleStart();
    } finally {
      host?.stop();
      host = undefined;
      release = undefined;
      starting = false;
    }
  });
}

chrome.runtime.onMessage.addListener((message: PublishMessage | AiRoomRequest, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== "offscreen") return;
  if (message.type === "ai-request") {
    if (!host || message.nodeId !== latest?.nodeId) {
      sendResponse({ ok: false, error: "AI ルームに接続されていません" });
      return;
    }
    void host.requestAi(message.roomId, message.messages, message.model).then(
      content => sendResponse({ ok: true, content }),
      () => sendResponse({ ok: false, error: "AI の応答を取得できませんでした" }),
    );
    return true;
  }
  if (message.type !== "publish") return;
  latest = message;
  if (host) host.publish(message);
  else void start(message).catch(() => {
    starting = false;
    notify({ target: "background", type: "net-status", status: "error" });
    scheduleStart();
  });
  sendResponse({ ok: true });
});
window.addEventListener("pagehide", () => { closing = true; clearTimeout(retry); release?.(); });
notify({ target: "background", type: "offscreen-ready" });
