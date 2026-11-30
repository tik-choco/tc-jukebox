import { vi } from "vitest";

/**
 * happy-dom 21 does not create a browsing context for iframes whose `src` setter is mocked,
 * so `contentWindow` is null. Give each iframe a stable stand-in window that only supports
 * `postMessage`, which is all the embed code uses. Restored by `vi.restoreAllMocks()`.
 */
export function stubIframeWindows() {
  const windows = new WeakMap<HTMLIFrameElement, Window>();
  return vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(function (this: HTMLIFrameElement) {
    let stand = windows.get(this);
    if (!stand) {
      stand = { postMessage() {} } as unknown as Window;
      windows.set(this, stand);
    }
    return stand;
  });
}
