import { connectVisualizerSource } from "../content/visualizer-source";
import init from "@tik-choco/mistlib";
import { MistaiError } from "@tik-choco/mistai";
import { configureNode, currentNodeId, ensureNode, ensureSharedDidIdentity, setNetworkEnabled } from "@tik-choco/mistseed";
import type { MistNode } from "@tik-choco/mistlib-web";
import type { NodeTransport } from "./host";
import { AOI_RANGE } from "../core/constants";
import type { AiRoomCancel, AiRoomRequest, FriendOffscreenRequest, GlobalRejoinRequest, OffscreenEvent, PublishMessage } from "../shared/messages";
import { FriendNetwork } from "./friend-network";
import { configureSongSharing } from "./ai-song-friends";
import { friendInviteInputKey } from "../shared/friends";
import type { FriendCommand, FriendTrack } from "../shared/friends";
import { OffscreenHost, deadline, retryDelay, sharedRooms } from "./host";
import { connectionRetryDelay, MAX_CONNECTION_RETRIES } from "../shared/connection-retry";
import { resolveRelaySignaling } from "./relays";
import { createVaultRuntime } from "./vault-runtime";
import { hasAiConsent } from "../shared/ai-consent";
import { AppError, aiErrorReply, appErrorReply } from "../shared/app-error";
import { resolveAiTarget } from "../shared/ai-config";
import { readAiSongAiContext, readAiSongSharingContext } from "./ai-song-context";
import { createPrivateStorage } from "./private-storage";
import { createLocalAudio } from "./local-audio";
import type { LocalAudioRequest } from "../shared/local-audio";
import { createAiSongRpc } from "./ai-song-rpc";
import { getAiSong } from "./ai-song-store";
import type { AiSongOffscreenRequest } from "../shared/ai-song-messages";
import type { GlobalAiPreviewRequest } from "../shared/global-ai";
import { createPreviewAudio } from "./preview-audio";
import { createVaultParts } from "./vault-parts";
import { networkDiagnostics } from "../shared/network-diagnostics";
import type { NetworkDiagnosticsRequest } from "../shared/network-diagnostics";
import { routeMistlibWarnings } from "./mistlib-warnings";
import { observePeerPaths } from "./peer-path";
import { encodeListenInvite, ListenRoom } from "./listen-room";
import { LISTEN_INVITE_DISPLAY_KEY, listenInviteInputKey } from "../shared/listen";
import type { ListenCommand, ListenOffscreenRequest, ListenSync, ListenView } from "../shared/listen";

networkDiagnostics.setSource("offscreen");
// Must run before mistlib opens its first peer connection.
observePeerPaths();
routeMistlibWarnings();

const localAudio = createLocalAudio(event => { void chrome.runtime.sendMessage(event).catch(() => {}); });

const privateStorage = createPrivateStorage(localStorage);

let resolveVaultNode: () => void;
const vaultNodeReady = new Promise<void>(resolve => { resolveVaultNode = resolve; });
const aiSongRpc = createAiSongRpc(privateStorage.isCurrent, () => deadline(vaultNodeReady, 30_000));
let vault: ReturnType<typeof createVaultRuntime> | undefined;

const notify = (event: OffscreenEvent): Promise<unknown> => {
  const message = latest ? { ...event, nodeId: latest.nodeId } : event;
  return chrome.runtime.sendMessage(message).catch(() => undefined);
};
let host: OffscreenHost | undefined;
const previewAudio = createPreviewAudio(() => host?.globalAi,
  event => { void chrome.runtime.sendMessage(event).catch(() => {}); });
const stopVisualizer = connectVisualizerSource(() => previewAudio.media ?? localAudio.media);
window.addEventListener("pagehide", stopVisualizer, { once: true });
let friends: FriendNetwork | undefined;
let listen: ListenRoom | undefined;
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
let wasmLoaded = false;
let configured = false;
let attempt = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
let closing = false;
let startup: Promise<void> | undefined;
const aiRequests = new Map<string, AbortController>();
const boundedNodes = new WeakSet<object>();

function resetFriendReady(): Promise<FriendNetwork> {
  const ready = new Promise<FriendNetwork>((resolve, reject) => { resolveFriends = resolve; rejectFriends = reject; });
  void ready.catch(() => {});
  return ready;
}

/** Resolves after the goodbye was sent. When the page is closing, members notice the lost connection instead. */
function stopListen(): Promise<void> {
  const left = listen?.leave(true) ?? Promise.resolve();
  listen = undefined;
  localStorage.removeItem(LISTEN_INVITE_DISPLAY_KEY);
  return left;
}

async function listenCommand(command: ListenCommand): Promise<{ ok: true } | { ok: false; error: string }> {
  const room = listen;
  if (closing || !room) return appErrorReply(undefined, "listenPreparing");
  let link: string | null = null;
  switch (command.type) {
    case "leave": case "end":
      await room.leave(command.type === "leave");
      return { ok: true };
    case "create":
      await room.create();
      return { ok: true };
    case "guest-control":
      room.allowGuestControl(command.allowed === true);
      return { ok: true };
    case "propose":
      return await room.propose(command.action) ? { ok: true } : appErrorReply(undefined, "listenFailed");
    case "invite": {
      const invite = room.invite();
      return invite && await friends?.inviteToListen(command.did, invite.secret)
        ? { ok: true } : appErrorReply(undefined, "listenInviteOffline");
    }
    case "dismiss":
      friends?.takeListenInvite(command.did);
      return { ok: true };
    case "accept": {
      const secret = friends?.takeListenInvite(command.did);
      if (!secret) return appErrorReply(undefined, "listenInviteExpired");
      link = encodeListenInvite({ did: command.did, secret });
      break;
    }
    case "join": {
      const key = listenInviteInputKey(command.inputId);
      link = localStorage.getItem(key);
      localStorage.removeItem(key);
    }
  }
  const result = link ? await room.join(link) : "invalid";
  return result === "ok" ? { ok: true } : appErrorReply(undefined, result === "own" ? "listenOwnInvite" : "listenInvalidInvite");
}

/** Keeps the displayed link in step with the room, also when this user becomes host in a handover. */
function listenChanged(view: ListenView | null, sync?: ListenSync): void {
  const link = listen?.invite()?.link;
  if (link) localStorage.setItem(LISTEN_INVITE_DISPLAY_KEY, link);
  else localStorage.removeItem(LISTEN_INVITE_DISPLAY_KEY);
  void notify({ target: "background", type: "listen-view", view, ...(sync ? { sync } : {}) });
}

function stopFriends(): void {
  friendGeneration++;
  friendAttempt++;
  clearTimeout(friendRetry);
  friendRetry = undefined;
  friendRetryAttempt = 0;
  rejectFriends(new AppError("errOffscreenFriendsStopped"));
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
    const pending = ensureSharedDidIdentity({ app: "tc-jukebox", storage: privateStorage.storage });
    const identity = await deadline(pending, 30_000);
    if (closing || generation !== friendGeneration || attempt !== friendAttempt) return;
    notify({ target: "background", type: "offscreen-identity", did: identity.did });
    network = new FriendNetwork(node, sharedRooms, identity, currentNodeId(), privateStorage.storage, state => {
      if (generation === friendGeneration && attempt === friendAttempt) notify({ target: "background", type: "friend-state", state });
    });
    friends = network;
    configureSongSharing(network, () => !closing && generation === friendGeneration && attempt === friendAttempt, privateStorage.storage);
    await deadline(network.start(), 30_000);
    if (closing || generation !== friendGeneration || attempt !== friendAttempt) return;
    if (friendPublication) network.publish(friendPublication.rev, friendPublication.tracks);
    friendRetryAttempt = 0;
    resolveFriends(network);
    notify({ target: "background", type: "friend-status", status: "ready" });
  } catch (error) {
    if (closing || generation !== friendGeneration || attempt !== friendAttempt) return;
    networkDiagnostics.record("p2p", "error", () => ({ event: "initialization-failed", room: "pair", error }));
    friendAttempt++;
    network?.stop();
    friends = undefined;
    friendFailed = true;
    const exhausted = friendRetryAttempt >= MAX_CONNECTION_RETRIES;
    rejectFriends(new AppError(exhausted ? "friendsConnectionUnavailable" : "friendsRetrying"));
    notify({ target: "background", type: "friend-status", status: exhausted ? "unavailable" : "error" });
    if (exhausted) return;
    const delayMs = connectionRetryDelay(friendRetryAttempt++, 5_000);
    networkDiagnostics.record("p2p", "info", () => ({ event: "retry", room: "pair", delayMs }));
    friendRetry = setTimeout(() => {
      friendRetry = undefined;
      void startFriends(node, generation);
    }, delayMs);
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
  if (closing || retry !== undefined || attempt >= MAX_CONNECTION_RETRIES) return;
  const delayMs = retryDelay(attempt++);
  networkDiagnostics.record("p2p", "info", () => ({ event: "retry", delayMs }));
  retry = setTimeout(() => {
    retry = undefined;
    if (latest) launchStart(latest);
  }, delayMs);
}

function launchStart(message: PublishMessage): void {
  if (starting || host || closing) return;
  starting = true;
  startup = start(message).catch(error => {
    if (closing) return;
    networkDiagnostics.record("p2p", "error", () => ({ event: "initialization-failed", error }));
    notify({ target: "background", type: "net-status", status: "error", reason: "offscreen-start-failed" });
    scheduleStart();
  }).finally(() => { starting = false; });
}

async function clearPrivateData(): Promise<void> {
  localAudio.stop();
  previewAudio.reset();
  closing = true;
  privateStorage.invalidate();
  aiSongRpc.dispose();
  for (const controller of aiRequests.values()) controller.abort();
  clearTimeout(retry);
  if (vault && vault.controller.getView().mode !== "off") vault.controller.disable();
  vault?.dispose();
  vault = undefined;
  friendPublication = undefined;
  const leftListen = stopListen();
  host?.globalAi.clear();
  host?.stop();
  await deadline(leftListen, 3000).catch(() => {});
  // Give connected friends a chance to receive bye before releasing their rooms.
  if (friends) await deadline(friends.clear(), 3000).catch(() => {});
  stopFriends();
  try { setNetworkEnabled(false); } catch { /* Finish clearing storage after room cleanup failures. */ }
  release?.();
  if (startup) await deadline(startup, 3000).catch(() => {});
  latest = undefined;
  localStorage.clear();
}

async function start(message: PublishMessage): Promise<void> {
  await navigator.locks.request("tc-jukebox-mist-node", { ifAvailable: true }, async lock => {
    if (closing) return;
    if (!lock) {
      networkDiagnostics.record("p2p", "error", () => ({ event: "initialization-failed", reason: "lock-unavailable" }));
      notify({ target: "background", type: "net-status", status: "error", reason: "lock-unavailable" });
      scheduleStart();
      return;
    }
    try {
      networkDiagnostics.record("p2p", "info", () => ({ event: "initialization-start" }));
      if (!wasmLoaded) {
        await init({ module_or_path: chrome.runtime.getURL("mistlib_wasm_bg.wasm") });
        wasmLoaded = true;
      }
      if (closing) return;
      if (!configured) {
        const signaling = await resolveRelaySignaling();
        if (closing) return;
        networkDiagnostics.record("p2p", "info", () => ({ event: "signaling-start", reason: "nostr-auto", count: signaling.nostr.relays.length }));
        // A fresh key prevents session restore from retaining a GLOBAL transport identity.
        configureNode({ app: "tc-jukebox", nodeIdKey: `tc-jukebox:node-id:${crypto.randomUUID()}`, config: {
          signaling,
          aoiRange: AOI_RANGE,
        }, onReady: boundRoomJoins });
        configured = true;
      }
      const node = await ensureNode();
      if (closing) return;
      networkDiagnostics.record("p2p", "info", () => ({ event: "initialization-ready" }));
      resolveVaultNode();
      // Shared storage replicates blobs. Keep the private identity in the extension
      // origin's localStorage mirror until an encrypted backend is available.
      void startFriends(node, friendGeneration);
      listen = new ListenRoom(node, sharedRooms,
        () => deadline(ensureSharedDidIdentity({ app: "tc-jukebox", storage: privateStorage.storage }), 30_000),
        currentNodeId(), listenChanged, undefined,
        action => { void notify({ target: "background", type: "listen-propose", action }); });
      const parts = createVaultParts(undefined, undefined, privateStorage.isCurrent);
      host = new OffscreenHost(node, notify, sharedRooms, currentNodeId(), {
        read: song => parts.read(song.partId),
        onCatalog: songs => notify({ target: "background", type: "global-ai-catalog", songs }),
        onReset: previewAudio.reset,
      });
      host.publish(latest ?? message);
      void host.start();
      attempt = 0;
      await new Promise<void>(resolve => { release = resolve; });
    } finally {
      void stopListen();
      stopFriends();
      host?.stop();
      host = undefined;
      release = undefined;
    }
  });
}

function rejoinGlobal(manual = false): boolean {
  if (closing || !latest?.global || latest.global === "off") return false;
  if (host) host.rejoin(manual);
  else if (manual && !starting && retry === undefined && attempt >= MAX_CONNECTION_RETRIES) {
    attempt = 0;
    scheduleStart();
  }
  return true;
}

window.addEventListener("online", () => rejoinGlobal());
chrome.runtime.onMessage.addListener((message: PublishMessage | GlobalRejoinRequest | AiRoomRequest | AiRoomCancel | FriendOffscreenRequest | LocalAudioRequest | GlobalAiPreviewRequest | AiSongOffscreenRequest | NetworkDiagnosticsRequest | ListenOffscreenRequest, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== "offscreen") return;
  // Only the service worker may enable transport or send payloads on this channel.
  if (sender.tab || (sender.url && sender.url !== chrome.runtime.getURL("background.js"))) return;
  if (message.type === "global-rejoin") {
    sendResponse({ ok: rejoinGlobal(message.manual === true) });
    return;
  }
  if (message.type === "network-diagnostics") {
    if (sender.url !== chrome.runtime.getURL("background.js")) return;
    if (message.action === "recording") {
      networkDiagnostics.setEnabled(message.enabled === true);
      sendResponse({ entries: [] });
      return;
    }
    if (message.action === "clear") networkDiagnostics.clear();
    sendResponse({ entries: networkDiagnostics.snapshot() });
    return;
  }
  if (message.type === "local-audio") {
    void localAudio.command(message).then(() => sendResponse({ ok: true }),
      () => sendResponse(appErrorReply(undefined, "errLocalAudioLoadFailed")));
    return true;
  }
  if (message.type === "global-ai-audio") {
    if (closing) { sendResponse({ ok: false }); return; }
    void previewAudio.command(message).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (message.type === "ai-song-share" || message.type === "ai-song-revoke") {
    void deadline(friendReady, 3000).then(async network => {
      if (closing) throw new AppError("errOffscreenShareStopped");
      if (message.type === "ai-song-share") {
        if (!(await readAiSongSharingContext()).enabled) throw new AppError("errOffscreenAiConsentRequired");
        await network.shareSong(message.id);
      } else if ((await getAiSong(message.id))?.visibility !== "friends") await network.revokeSong(message.id);
      return { ok: true };
    }).then(sendResponse, () => sendResponse(appErrorReply(undefined, "errOffscreenFriendShareFailed")));
    return true;
  }
  if (message.type === "ai-approval-changed") {
    aiSongRpc.approvalChanged();
    return;
  }
  if (message.type === "ai-song-compose" || message.type === "ai-song-models" || message.type === "ai-song-cancel") {
    void aiSongRpc.handle(message).then(sendResponse);
    return true;
  }
  if (message.type === "friend-command" || message.type === "friend-publish" || message.type === "friend-clear") {
    if (message.type === "friend-clear") {
      void clearPrivateData().then(() => sendResponse({ ok: true }),
        () => sendResponse(appErrorReply(undefined, "errOffscreenClearFailed")));
      return true;
    }
    if (message.nodeId !== latest?.nodeId) { sendResponse(appErrorReply(undefined, "friendsPreparing")); return; }
    if (message.type === "friend-publish") {
      friendPublication = { rev: message.rev, tracks: message.tracks };
      friends?.publish(message.rev, message.tracks);
      sendResponse({ ok: true });
      return;
    }
    if (friendFailed) {
      sendResponse(appErrorReply(undefined, friendRetry === undefined ? "friendsConnectionUnavailable" : "friendsRetrying"));
      return;
    }
    void deadline(friendReady, 3000).then(async network => {
      const command = message.command;
      let internalCommand: FriendCommand;
      if (command.type === "preview" || command.type === "request") {
        if (!("inputId" in command) || typeof command.inputId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(command.inputId)) {
          return appErrorReply(undefined, "friendsInviteProcessError");
        }
        const key = friendInviteInputKey(command.inputId);
        const link = localStorage.getItem(key);
        localStorage.removeItem(key);
        if (!link) return appErrorReply(undefined, "friendsInviteInputMissing");
        internalCommand = command.type === "preview" ? { type: "preview", link }
          : { type: "request", link, name: command.name };
      } else internalCommand = command;
      return network.command(internalCommand);
    }).then(sendResponse, () => sendResponse(appErrorReply(undefined, "friendsConnectionUnavailable")));
    return true;
  }
  if (message.type === "listen-command" || message.type === "listen-playback") {
    if (message.nodeId !== latest?.nodeId) { sendResponse(appErrorReply(undefined, "listenPreparing")); return; }
    if (message.type === "listen-playback") {
      listen?.playback(message);
      sendResponse({ ok: true });
      return;
    }
    void listenCommand(message.command).then(sendResponse, () => sendResponse(appErrorReply(undefined, "listenFailed")));
    return true;
  }
  if (message.type === "ai-cancel") {
    aiRequests.get(message.requestId)?.abort();
    sendResponse({ ok: true });
    return;
  }
  if (message.type === "ai-request") {
    if (closing || !host || message.nodeId !== latest?.nodeId || aiRequests.has(message.requestId)) {
      sendResponse(aiErrorReply(new MistaiError("PROVIDER_DISCONNECTED", ""), "errAiResponseFailed"));
      return;
    }
    const controller = new AbortController();
    aiRequests.set(message.requestId, controller);
    const task = message.task ?? "tagging";
    void readAiSongAiContext(task).then(data => {
      controller.signal.throwIfAborted();
      const target = resolveAiTarget(data.settings, task);
      if (closing || !host || !hasAiConsent(data, task) || target?.mode !== "room"
        || target.roomId !== message.roomId || target.model !== (message.model ?? "")
        || (target.reasoningEffort ?? "none") !== (message.reasoningEffort ?? "none")) {
        throw new AppError("errOffscreenAiConsentRequired");
      }
      return host.requestAi(message.roomId, message.messages, message.model, controller.signal, message.reasoningEffort);
    }).finally(() => {
      aiRequests.delete(message.requestId);
    }).then(
      content => sendResponse({ ok: true, content }),
      error => sendResponse(aiErrorReply(error, "errAiResponseFailed")),
    );
    return true;
  }
  if (message.type !== "publish") return;
  if (closing) return;
  networkDiagnostics.setEnabled(message.diagnosticsEnabled === true);
  vault ??= createVaultRuntime(() => deadline(vaultNodeReady, 30_000), privateStorage);
  latest = message;
  if (host) {
    host.publish(message);
    notify({ target: "background", type: "global-ai-catalog", songs: host.globalAi.catalog });
  }
  else if (attempt === 0) launchStart(message);
  sendResponse({ ok: true });
});
window.addEventListener("pagehide", () => {
  closing = true;
  localAudio.stop();
  previewAudio.reset();
  void stopListen();
  host?.stop();
  aiSongRpc.dispose();
  vault?.dispose();
  stopFriends();
  clearTimeout(retry);
  try { setNetworkEnabled(false); } finally { release?.(); }
}, { once: true });
notify({ target: "background", type: "offscreen-ready" });
