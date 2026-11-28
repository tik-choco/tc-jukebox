import type { OverlayUi } from "../shared/storage";

export interface OverlayTabState {
  overlayUi?: OverlayUi;
  hidden: boolean;
}

/** Session storage survives service worker restarts and page navigation. */
export function createOverlayTabs() {
  let tabs: Record<string, OverlayTabState> = {};

  async function store(next: typeof tabs): Promise<void> {
    await chrome.storage.session.set({ overlayTabs: next });
    tabs = next;
  }

  return {
    async load(): Promise<void> {
      const session = await chrome.storage.session.get<{ overlayTabs?: typeof tabs }>("overlayTabs");
      tabs = session.overlayTabs ?? {};
    },
    get(tabId: number): OverlayTabState {
      return tabs[String(tabId)] ?? { hidden: false };
    },
    async ensure(tabId: number, initial?: OverlayUi): Promise<OverlayTabState> {
      const key = String(tabId);
      if (!tabs[key]) await store({ ...tabs, [key]: { hidden: false, ...(initial ? { overlayUi: { ...initial } } : {}) } });
      return tabs[key];
    },
    async setUi(tabId: number, overlayUi: OverlayUi): Promise<void> {
      const key = String(tabId);
      await store({ ...tabs, [key]: { ...this.get(tabId), overlayUi: { ...overlayUi } } });
    },
    async setHidden(tabId: number, hidden: boolean): Promise<boolean> {
      const key = String(tabId);
      const previous = this.get(tabId);
      if (previous.hidden === hidden) return false;
      await store({ ...tabs, [key]: { ...previous, hidden } });
      return true;
    },
    /**
     * プリレンダリングなどでタブが置き換わったとき (tabs.onReplaced)、旧タブの状態 (位置・最小化・「このタブで閉じる」) を新しいタブ ID へ移す。
     * 置き換え先が接続直後に既定値で作った状態より、利用者が旧タブで選んだ状態を優先する。
     */
    async replace(removedTabId: number, addedTabId: number): Promise<void> {
      const from = String(removedTabId);
      const to = String(addedTabId);
      if (!tabs[from] || from === to) return;
      const next = { ...tabs, [to]: tabs[from] };
      delete next[from];
      await store(next);
    },
    async remove(tabId: number): Promise<void> {
      const key = String(tabId);
      if (!tabs[key]) return;
      const next = { ...tabs };
      delete next[key];
      await store(next);
    },
  };
}
