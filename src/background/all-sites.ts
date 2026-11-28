const SCRIPT_ID = "tc-jukebox-all-sites";
const origins = ["<all_urls>"];

/** Reconcile persisted consent with the browser grant and dynamic overlay registration. */
export async function syncAllSites(enabled: boolean): Promise<boolean> {
  if (!chrome.scripting || !chrome.permissions) return false;
  const granted = await chrome.permissions.contains({ origins });
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (!enabled || !granted) {
    if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    if (!enabled && granted) await chrome.permissions.remove({ origins });
    return false;
  }
  const matches = chrome.runtime.getManifest().content_scripts
    ?.filter(script => script.js?.includes("overlay.js"))
    .flatMap(script => script.matches ?? []) ?? [];
  const script: chrome.scripting.RegisteredContentScript = {
    id: SCRIPT_ID, js: ["overlay.js"], matches: origins, excludeMatches: matches,
    allFrames: false, runAt: "document_idle", persistAcrossSessions: true,
  };
  if (registered.length) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
  return true;
}
