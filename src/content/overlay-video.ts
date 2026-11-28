type FrameState = { key: string; ready?: boolean; error?: boolean };

const FRAME_READY_TIMEOUT = 4_000;

export function createOverlayVideo(region: HTMLElement, onUnavailable: (key: string) => void) {
  let frame: HTMLIFrameElement | undefined;
  let key: string | undefined;
  let failedKey: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(timer);
    frame?.remove();
    frame = undefined;
    key = undefined;
    region.hidden = true;
  }

  function unavailable(failed: string) {
    failedKey = failed;
    clear();
    onUnavailable(failed);
  }

  function failed(state: FrameState | undefined): boolean {
    return !!state && (state.error || failedKey === state.key);
  }

  return {
    clear,
    failed,
    render(state: FrameState | undefined, visible: boolean) {
      if (!state || failed(state)) { clear(); return; }
      if (key !== state.key) clear();
      region.hidden = !visible;
      if (frame) {
        if (state.ready) clearTimeout(timer);
        return;
      }
      if (!visible) return;

      try {
        const url = new URL(chrome.runtime.getURL("embed-frame.html"));
        url.hash = encodeURIComponent(state.key);
        frame = document.createElement("iframe");
        frame.title = "TC Jukebox 動画プレーヤー";
        frame.referrerPolicy = "no-referrer";
        // Chrome resolves the dynamic WAR URL to the canonical extension origin.
        // A 'src' allowlist would match the pre-redirect origin and block delegation.
        frame.allow = "autoplay *; encrypted-media *; fullscreen *";
        frame.src = url.href;
        key = state.key;
        region.append(frame);
        // A CSP-blocked navigation can still fire the iframe's load event.
        // Only the extension Port's ready acknowledgement proves it loaded.
        timer = setTimeout(() => unavailable(state.key), FRAME_READY_TIMEOUT);
      } catch {
        unavailable(state.key);
      }
    },
  };
}

