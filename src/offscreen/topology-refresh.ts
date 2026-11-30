import { EVENT_NEIGHBORS } from "@tik-choco/mistlib-web";

const TOPOLOGY_REFRESH_INTERVAL_MS = 5_000;

/** mistseed normalizes unattributed topology events into a room-local refresh. */
export const isTopologyRefresh = (type: number, from: string, payload: unknown): boolean =>
  type === EVENT_NEIGHBORS && from === "" && payload === null;

export function createTopologyRefreshThrottle(send: () => void, canSend: () => boolean) {
  let lastSent: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!canSend()) { lastSent = undefined; return; }
    lastSent = performance.now();
    send();
  };
  return {
    request() {
      const remaining = lastSent === undefined ? 0 : TOPOLOGY_REFRESH_INTERVAL_MS - (performance.now() - lastSent);
      if (remaining <= 0) run();
      else if (timer === undefined) timer = setTimeout(run, remaining);
    },
    reset() {
      clearTimeout(timer);
      timer = lastSent = undefined;
    },
  };
}
