import type { VaultController } from "@tik-choco/mistvault";

/** Only extension documents subscribe. The service worker never receives codes. */
export function serveVaultSecrets(controller: VaultController): () => void {
  const channel = new BroadcastChannel("tc-jukebox-vault-secret");
  channel.onmessage = event => {
    const request = event.data;
    if (!request || typeof request.id !== "string" || request.id.length > 128 || !Array.isArray(request.args)) return;
    if (request.method === "revealCode" && request.args.length === 0) {
      channel.postMessage({ id: request.id, ok: true, value: controller.revealCode() });
    } else if (request.method === "importCode" && request.args.length === 1 &&
      typeof request.args[0] === "string" && request.args[0].length <= 256) {
      channel.postMessage({ id: request.id, ok: true, value: controller.importCode(request.args[0]) });
    }
  };
  return () => channel.close();
}
