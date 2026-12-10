import { localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { createQueueEditor } from "../shared/queue-editor";
import type { QueueRequest, QueueResult } from "../shared/messages";

export function openDashboardQueue() {
  const existing = document.querySelector<HTMLDialogElement>("dialog.dashboard-queue");
  if (existing) { existing.focus(); return; }
  const previous = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "confirm-dialog glass dashboard-queue";
  dialog.setAttribute("aria-label", t("queueDialogPlaybackQueue"));
  const status = document.createElement("p");
  status.setAttribute("role", "alert");
  let active = true;
  let sequence = 0;
  const load = async () => {
    const request = ++sequence;
    const result: QueueResult | undefined = await chrome.runtime.sendMessage({ target: "background", type: "queue-state" });
    if (!active || request !== sequence) return;
    if (!result?.ok) throw new Error(result ? formatAppError(result, "nowPlayingCouldNotLoadTheQueue") : t("nowPlayingCouldNotLoadTheQueue"));
    editor.update(result.queue, result.queueIndex, result.revision, result.radio);
  };
  const reload = () => { void load().catch(error => { if (active) status.textContent = formatAppError(error, "nowPlayingCouldNotLoadTheQueue"); }); };
  const send = async (request: QueueRequest | { type: "radio-stop" }) => {
    status.textContent = "";
    try {
      const result = await chrome.runtime.sendMessage({ target: "background", ...request });
      if (!result?.ok) {
        reload();
        throw new Error(result ? formatAppError(result, "queueDialogQueueOperationFailed") : t("queueDialogQueueOperationFailed"));
      }
      await load();
    } catch (error) { if (active) status.textContent = formatAppError(error, "queueDialogQueueOperationFailed"); }
  };
  const editor = createQueueEditor({
    request: request => { void send(request); },
    stopRadio: () => { void send({ type: "radio-stop" }); },
  });
  const close = document.createElement("button");
  close.type = "button";
  close.className = "text";
  close.textContent = t("playlistPickerClose");
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && changes.player) reload();
  };
  chrome.storage.onChanged.addListener(changed);
  const finish = () => {
    if (!active) return;
    active = false;
    chrome.storage.onChanged.removeListener(changed);
    dialog.close();
    dialog.remove();
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  };
  close.addEventListener("click", finish);
  dialog.addEventListener("cancel", event => { event.preventDefault(); finish(); });
  dialog.addEventListener("close", finish);
  dialog.append(editor.element, status, close);
  document.body.append(dialog);
  dialog.showModal();
  close.focus();
  reload();
}
