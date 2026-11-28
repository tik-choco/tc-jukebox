import init from "@tik-choco/mistlib";
import { MistNode } from "@tik-choco/mistlib-web";
import { AOI_RANGE, MIST_INVITE_CODE, MIST_INVITE_SALT } from "../core/constants";
import type { AiRoomRequest, OffscreenEvent, PublishMessage } from "../shared/messages";
import { OffscreenHost } from "./host";
import { resolveRelays } from "./relays";

const notify = (event: OffscreenEvent): void => {
  const message = latest ? { ...event, nodeId: latest.nodeId } : event;
  void chrome.runtime.sendMessage(message).catch(() => {});
};
let host: OffscreenHost | undefined;
let starting = false;
let latest: PublishMessage | undefined;
let release: (() => void) | undefined;

async function start(message: PublishMessage): Promise<void> {
  if (starting || host) return;
  starting = true;
  await navigator.locks.request("tc-jukebox-mist-node", { ifAvailable: true }, async lock => {
    if (!lock) {
      starting = false;
      notify({ target: "background", type: "net-status", status: "error" });
      return;
    }
    try {
      await init({ module_or_path: chrome.runtime.getURL("mistlib_wasm_bg.wasm") });
      const relays = await resolveRelays();
      const node = new MistNode(message.nodeId, {
        signaling: { mode: "nostr", nostr: {
          relays, discoveryKind: 25049, messageKind: 25050, ttlSeconds: 600,
          inviteSalt: MIST_INVITE_SALT, inviteCode: MIST_INVITE_CODE,
        } },
        aoiRange: AOI_RANGE,
      });
      host = new OffscreenHost(node, notify);
      host.publish(latest ?? message);
      void host.start();
      await new Promise<void>(resolve => { release = resolve; });
    } catch {
      notify({ target: "background", type: "net-status", status: "error" });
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
  });
  sendResponse({ ok: true });
});
window.addEventListener("pagehide", () => { release?.(); });
notify({ target: "background", type: "offscreen-ready" });
