import type { VaultController, VaultView } from "@tik-choco/mistvault";

/** mistvault's visible-page poll pauses in permanently hidden offscreen documents. */
export function pollOffscreenVault(controller: VaultController): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let restoring = false;
  let disposed = false;
  const active = (view: VaultView) => view.mode !== "off" && view.appEnabled;
  const tick = () => {
    const view = controller.getView();
    if (disposed || restoring || !active(view) || ["saving", "restoring", "searching", "noProvider"].includes(view.status)) return;
    restoring = true;
    void controller.restoreNow().catch(() => {}).finally(() => { restoring = false; });
  };
  const update = (view: VaultView) => {
    if (active(view) && !timer) timer = setInterval(tick, 60_000);
    if (!active(view) && timer) { clearInterval(timer); timer = undefined; }
  };
  update(controller.getView());
  const unsubscribe = controller.subscribe(update);
  return () => {
    disposed = true;
    clearInterval(timer);
    unsubscribe();
  };
}
