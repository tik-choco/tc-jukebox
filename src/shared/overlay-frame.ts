const KEY = /^[\w-]{1,128}$/;

export function overlayFrameKey(hash: string): string | undefined {
  if (!hash.startsWith("#")) return;
  try {
    const key = decodeURIComponent(hash.slice(1));
    if (KEY.test(key)) return key;
  } catch { /* Malformed page URLs never establish a playback connection. */ }
}

/** A WAR can use either the canonical extension origin or its session dynamic URL. */
export function isOverlayFrameSender(
  sender: chrome.runtime.MessageSender | undefined, key: string, tabId: number,
  extensionId = chrome.runtime.id, frameUrl = chrome.runtime.getURL("embed-frame.html"),
): boolean {
  if (!KEY.test(key) || sender?.id !== extensionId || sender.tab?.id !== tabId
    || typeof sender.frameId !== "number" || sender.frameId <= 0 || !sender.url) return false;
  try {
    const url = new URL(sender.url);
    const runtimeUrl = new URL(frameUrl);
    const hosts = new Set([extensionId, runtimeUrl.hostname]);
    return url.protocol === "chrome-extension:" && hosts.has(url.hostname)
      && !url.username && !url.password && !url.port
      && url.pathname === "/embed-frame.html" && !url.search
      && overlayFrameKey(url.hash) === key;
  } catch { return false; }
}
