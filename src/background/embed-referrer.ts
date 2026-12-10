const RULE_ID = 1;

export function embedReferrerRule(extensionId: string): chrome.declarativeNetRequest.Rule {
  return {
    id: RULE_ID,
    priority: 1,
    action: {
      type: "modifyHeaders",
      requestHeaders: [{ header: "Referer", operation: "set", value: "https://github.com/tik-choco/tc-jukebox" }],
    },
    condition: {
      initiatorDomains: [extensionId],
      resourceTypes: ["sub_frame"],
      regexFilter: "^https://www\\.youtube(-nocookie)?\\.com/embed/",
      isUrlFilterCaseSensitive: true,
    },
  };
}

let installing: Promise<void> | undefined;

export function ensureEmbedReferrer(): Promise<void> {
  return installing ??= (async () => {
    const api = chrome.declarativeNetRequest;
    if (!api) return;
    await api.updateDynamicRules({ removeRuleIds: [RULE_ID], addRules: [embedReferrerRule(chrome.runtime.id)] });
  })().catch(() => {
    installing = undefined;
    console.warn("Could not install the TC Jukebox embed Referer rule.");
  });
}
