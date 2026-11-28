import init from "@tik-choco/mistlib";
import { configureNode, currentNodeId, ensureNode, mistSignalingConfig, ensureSharedDidIdentity } from "@tik-choco/mistseed";
import type { MistNode } from "@tik-choco/mistlib-web";
import type { NodeTransport } from "./host";
import { AOI_RANGE } from "../core/constants";
import type { AiRoomRequest, FriendOffscreenRequest, OffscreenEvent, PublishMessage } from "../shared/messages";
import { FriendNetwork } from "./friend-network";
import { emptyFriendState, friendInviteDisplayKey, friendInviteInputKey } from "../shared/friends";
import type { FriendCommand, FriendTrack } from "../shared/friends";
import { OffscreenHost, deadline, retryDelay, sharedRooms } from "./host";
import { resolveRelays } from "./relays";
import { createVaultRuntime } from "./vault-runtime";

let resolveVaultNode: () => void;
const vaultNodeReady = new Promise<void>(resolve => { resolveVaultNode = resolve; });
const vault = createVaultRuntime(() => deadline(vaultNodeReady, 30_000));

const notify = (event: OffscreenEvent): void => {
  const message = latest ? { ...event, nodeId: latest.nodeId } : event;
  void chrome.runtime.sendMessage(message).catch(() => {});
};
let host: OffscreenHost | undefined;
let friends: FriendNetwork | undefined;
let resolveFriends: (network: FriendNetwork) => void;
let rejectFriends: (error: Error) => void;
let friendReady = resetFriendReady();
let friendGeneration = 0;
let friendAttempt = 0;
let friendRetryAttempt = 0;
let friendRetry: ReturnType<typeof setTimeout> | undefined;
let friendFailed = false;
let friendPublication: { rev: number; tracks: FriendTrack[] } | undefined;
let starting = false;
let latest: PublishMessage | undefined;
let release: (() => void) | undefined;
let configured = false;
let attempt = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
let closing = false;
const boundedNodes = new WeakSet<object>();

function resetFriendReady(): Promise<FriendNetwork> {
  const ready = new Promise<FriendNetwork>((resolve, reject) => { resolveFriends = resolve; rejectFriends = reject; });
  void ready.catch(() => {});
  return ready;
}

function stopFriends(): void {
  friendGeneration++;
  friendAttempt++;
  clearTimeout(friendRetry);
  friendRetry = undefined;
  friendRetryAttempt = 0;
  rejectFriends(new Error("フレンド接続が停止しました"));
  friends?.stop();
  friends = undefined;
  friendFailed = false;
  friendReady = resetFriendReady();
}

async function startFriends(node: NodeTransport, generation: number): Promise<void> {
  if (closing || generation !== friendGeneration) return;
  const attempt = ++friendAttempt;
  if (!friendFailed) notify({ target: "background", type: "friend-status", status: "starting" });
  if (friendFailed) friendReady = resetFriendReady();
  friendFailed = false;
  let network: FriendNetwork | undefined;
  try {
    const identity = await deadline(ensureSharedDidIdentity({ app: "tc-jukebox" }), 30_000);
    if (closing || generation !== friendGeneration || attempt !== friendAttempt) return;
    notify({ target: "background", type: "offscreen-identity", did: identity.did });
    network = new FriendNetwork(node, sharedRooms, identity, currentNodeId(), localStorage, state => {
      if (generation === friendGeneration && attempt === friendAttempt) notify({ target: "background", type: "friend-state", state });
    });
    friends = network;
    await deadline(network.start(), 30_000);
    if (closing || generation !== friendGeneration || attempt !== friendAttempt) { network.stop(); return; }
    if (friendPublication) network.publish(friendPublication.rev, friendPublication.tracks);
    friendRetryAttempt = 0;
    resolveFriends(network);
    notify({ target: "background", type: "friend-status", status: "ready" });
  } catch {
    network?.stop();
    if (closing || generation !== friendGeneration || attempt !== friendAttempt) return;
    friendAttempt++;
    friends = undefined;
    friendFailed = true;
    rejectFriends(new Error("フレンド機能を開始できませんでした。再試行中…"));
    notify({ target: "background", type: "friend-status", status: "error" });
    friendRetry = setTimeout(() => {
      friendRetry = undefined;
      void startFriends(node, generation);
    }, Math.min(5_000 * 2 ** Math.min(friendRetryAttempt++, 6), 300_000));
  }
}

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
      resolveVaultNode();
      // Shared storage replicates blobs. Keep the private identity in the extension
      // origin's localStorage mirror until an encrypted backend is available.
      void startFriends(node, friendGeneration);
      host = new OffscreenHost(node, notify, sharedRooms, currentNodeId());
      attempt = 0;
      host.publish(latest ?? message);
      void host.start();
      await new Promise<void>(resolve => { release = resolve; });
    } catch {
      notify({ target: "background", type: "net-status", status: "error" });
      scheduleStart();
    } finally {
      stopFriends();
      host?.stop();
      host = undefined;
      release = undefined;
      starting = false;
    }
  });
}

chrome.runtime.onMessage.addListener((message: PublishMessage | AiRoomRequest | FriendOffscreenRequest, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== "offscreen") return;
  if (message.type === "friend-command" || message.type === "friend-publish" || message.type === "friend-clear") {
    // Service-worker senders may omit url. Extension documents always have one.
    if (sender.tab || (sender.url && sender.url !== chrome.runtime.getURL("background.js"))) return;
    if (message.type === "friend-clear") {
      if (vault.controller.getView().mode !== "off") vault.controller.disable();
      friendPublication = undefined;
      if (friends) {
        friends.publish(0, []);
        void friends.clear().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false, error: "フレンドデータを消去できませんでした" }));
      }
      else {
        try {
          const saved = JSON.parse(localStorage.getItem("tc-jukebox:friends:v1") ?? "{}");
          for (const invite of saved.invites ?? []) if (typeof invite.id === "string") localStorage.removeItem(friendInviteDisplayKey(invite.id));
        } catch { /* Clear corrupt state as well. */ }
        try {
          localStorage.setItem("tc-jukebox:friends:v1", "{}");
          notify({ target: "background", type: "friend-state", state: emptyFriendState() });
          sendResponse({ ok: true });
        } catch { sendResponse({ ok: false, error: "フレンドデータを消去できませんでした" }); }
      }
      return true;
    }
    if (message.nodeId !== latest?.nodeId) { sendResponse({ ok: false, error: "接続を準備しています" }); return; }
    if (message.type === "friend-publish") {
      friendPublication = { rev: message.rev, tracks: message.tracks };
      friends?.publish(message.rev, message.tracks);
      sendResponse({ ok: true });
      return;
    }
    if (friendFailed) { sendResponse({ ok: false, error: "フレンド機能を開始できませんでした。再試行中…" }); return; }
    void deadline(friendReady, 3000).then(async network => {
      const command = message.command;
      let internalCommand: FriendCommand;
      if (command.type === "preview" || command.type === "request") {
        if (!("inputId" in command) || typeof command.inputId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(command.inputId)) {
          return { ok: false, error: "招待リンクの入力が不正です" };
        }
        const key = friendInviteInputKey(command.inputId);
        const link = localStorage.getItem(key);
        localStorage.removeItem(key);
        if (!link) return { ok: false, error: "招待リンクが見つかりません。もう一度入力してください" };
        internalCommand = command.type === "preview" ? { type: "preview", link }
          : { type: "request", link, name: command.name };
      } else internalCommand = command;
      return network.command(internalCommand);
    }).then(sendResponse, () => sendResponse({ ok: false, error: "フレンド接続を準備できませんでした" }));
    return true;
  }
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
window.addEventListener("pagehide", () => { closing = true; vault.dispose(); stopFriends(); clearTimeout(retry); release?.(); });
notify({ target: "background", type: "offscreen-ready" });
