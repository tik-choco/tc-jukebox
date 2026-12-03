import { localizedMessage as t } from "./localized-message";
import type { PlayerView } from "./messages";
import type { PlayerControlCommand } from "./player-controls";

export function showPlayerShortcuts() {
  if (document.querySelector("dialog.player-shortcuts")) return;
  const previous = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "confirm-dialog glass player-shortcuts";
  dialog.setAttribute("aria-label", t("playerKeyboardKeyboardShortcuts"));
  const heading = document.createElement("h2");
  heading.textContent = t("playerKeyboardKeyboardShortcuts");
  const list = document.createElement("dl");
  for (const [key, action] of [["Space / k", t("commandPlaybackToggle")], ["Shift+N / Shift+P", t("playerKeyboardNextOrPreviousTrack")], ["← / →", t("playerKeyboardSeekBackOrForward5Seconds")], ["↑ / ↓", t("playerKeyboardRaiseOrLowerVolume")], ["m", t("playerKeyboardMute")], ["?", t("playerKeyboardOpenThisList")]]) {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = key;
    description.textContent = action;
    list.append(term, description);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "text";
  close.textContent = t("playlistPickerClose");
  const finish = () => { dialog.close(); dialog.remove(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  close.addEventListener("click", finish);
  dialog.addEventListener("cancel", event => { event.preventDefault(); finish(); });
  dialog.append(heading, list, close);
  document.body.append(dialog);
  dialog.showModal();
  close.focus();
}

export function hasKeyboardDialog(event: KeyboardEvent, target: Document = document): boolean {
  return target.querySelector("dialog[open]") !== null
    || event.composedPath().some(node => node instanceof Element && node.matches("dialog"));
}

export function installPlayerKeyboard(options: { getState: () => PlayerView | undefined; command: PlayerControlCommand; help?: () => void }, target: Document = document) {
  const listener = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.repeat || event.isComposing) return;
    if (event.composedPath().some(node => node instanceof Element && node.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))) return;
    if (hasKeyboardDialog(event, target)) return;
    const state = options.getState();
    const key = event.key.toLowerCase();
    if (key === " " && event.composedPath().some(node => node instanceof Element && node.matches('button, a[href], [role="button"]'))) return;
    if (key === "?") { event.preventDefault(); (options.help ?? showPlayerShortcuts)(); return; }
    if (!state) return;
    let handled = true;
    if (key === " " || key === "k") options.command("toggle");
    else if (event.shiftKey && key === "n" && !state.preview) options.command("next");
    else if (event.shiftKey && key === "p" && !state.preview) options.command("prev");
    else if (key === "arrowleft") options.command("seek", Math.max(0, state.position - 5));
    else if (key === "arrowright") options.command("seek", Math.min(state.duration || Infinity, state.position + 5));
    else if (key === "arrowup") options.command("volume", Math.min(100, state.volume + 5));
    else if (key === "arrowdown") options.command("volume", Math.max(0, state.volume - 5));
    else if (key === "m") options.command("mute");
    else handled = false;
    if (handled) event.preventDefault();
  };
  target.addEventListener("keydown", listener);
  return () => target.removeEventListener("keydown", listener);
}
