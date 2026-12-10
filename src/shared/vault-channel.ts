import type { VaultChannel } from "@tik-choco/mistvault";

export const VAULT_CHANNEL_NAME = "tc-jukebox-vault-secret";

/** Adapts a same-origin BroadcastChannel to mistvault's VaultChannel transport. */
export function broadcastVaultChannel(channel: BroadcastChannel): VaultChannel {
  return {
    send: message => channel.postMessage(message),
    onMessage(callback) {
      const listener = (event: MessageEvent) => callback(event.data);
      channel.addEventListener("message", listener);
      return () => channel.removeEventListener("message", listener);
    },
  };
}
