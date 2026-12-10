import type { Track } from "../core/types";
import { playlistTrackSnapshot } from "./playlist-track";
import { localizedMessage as t } from "./localized-message";
import { formatAppError } from "./app-error";

interface PickerPlaylist { id: string; name: string; containsTrack: boolean }
type PickerTarget = Track[] | { page: true; trackId: string; pageTarget?: string; tabId?: number };
interface PickerOptions {
  notify?(message: string, completed: boolean): void;
  animate?(node: HTMLElement): void;
  nameInAddResult?: boolean;
  addTimeoutMs?: number;
}

/** Mount inside the caller's document or closed shadow root. */
export async function openPlaylistPicker(root: HTMLElement | ShadowRoot, target: PickerTarget, options: PickerOptions = {}): Promise<void> {
  if (Array.isArray(target) && !target.length) return;
  const tracks = Array.isArray(target) ? target.map(playlistTrackSnapshot) : undefined;
  const page = Array.isArray(target) ? undefined : target;
  const existing = root.querySelector<HTMLElement>(".playlist-picker");
  if (existing) { existing.querySelector<HTMLElement>("input, button")?.focus(); return; }
  const previous = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  const backdrop = document.createElement("div");
  backdrop.className = "playlist-picker playlist-picker-backdrop";
  const dialog = document.createElement("section");
  dialog.className = "playlist-picker-surface glass";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", t("playlistPickerTitle"));
  const heading = document.createElement("strong");
  heading.textContent = t("playlistPickerTitle");
  const list = document.createElement("div");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.id = "playlist-picker-status";
  status.textContent = t("playlistPickerLoading");
  const form = document.createElement("form");
  const name = document.createElement("input");
  name.type = "text";
  name.maxLength = 80;
  name.placeholder = t("playlistPickerNamePlaceholder");
  name.setAttribute("aria-label", t("playlistPickerNameLabel"));
  const create = document.createElement("button");
  create.type = "submit";
  create.className = "filled";
  create.setAttribute("aria-describedby", status.id);
  create.textContent = t("playlistPickerCreate");
  const close = document.createElement("button");
  close.type = "button";
  close.className = "text";
  close.textContent = t("playlistPickerClose");
  const finish = () => {
    backdrop.remove();
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  };
  close.addEventListener("click", finish);
  backdrop.addEventListener("click", event => { event.stopPropagation(); if (event.target === backdrop) finish(); });
  backdrop.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); finish(); }
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")].filter(node => !node.disabled);
    const active = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (event.shiftKey && active === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
    else if (!event.shiftKey && active === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
  });
  const request = async (message: object) => {
    const reply = await chrome.runtime.sendMessage({ target: "background", ...message });
    if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "playlistPickerActionFailed") : t("playlistPickerActionFailed"));
    return reply;
  };
  const add = async (message: object) => {
    const response = request(message);
    if (options.addTimeoutMs === undefined) return response;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([response, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(t("playlistPickerAddTimedOut"))), options.addTimeoutMs);
      })]);
    } finally {
      clearTimeout(timer);
    }
  };
  const report = (message: string, completed = false) => { status.textContent = message; options.notify?.(message, completed); };
  form.addEventListener("submit", event => {
    event.preventDefault();
    create.disabled = true;
    create.textContent = t("playlistPickerCreating");
    status.textContent = t("playlistPickerCreatingStatus");
    void request(page ? { type: "playlist-create-page", name: name.value, trackId: page.trackId,
      ...(page.pageTarget ? { pageTarget: page.pageTarget } : {}),
      ...(page.tabId === undefined ? {} : { tabId: page.tabId }) }
      : { type: "playlist-create", name: name.value, tracks }).then(() => {
      report(t("playlistPickerCreated"), true);
      finish();
    }).catch(error => { report(formatAppError(error, "playlistPickerCreateFailed")); create.disabled = false; create.textContent = t("playlistPickerCreate"); });
  });
  form.append(name, create);
  dialog.append(heading, list, form, close, status);
  backdrop.append(dialog);
  root.append(backdrop);
  options.animate?.(dialog);
  name.focus();
  try {
    const reply = await request({ type: "playlist-list", ...(page ?? { track: tracks?.[0] }) });
    if (!backdrop.isConnected) return;
    const playlists = (reply.playlists ?? []) as PickerPlaylist[];
    status.textContent = playlists.length ? "" : t("playlistPickerEmpty");
    for (const playlist of playlists) {
      const label = document.createElement("label");
      label.className = "state-layer";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = playlist.containsTrack;
      checkbox.disabled = checkbox.checked;
      const playlistName = playlist.name || t("playlistPickerUntitled");
      checkbox.addEventListener("change", () => {
        checkbox.disabled = true;
        void add(page ? { type: "playlist-add-page", id: playlist.id, trackId: page.trackId,
          ...(page.pageTarget ? { pageTarget: page.pageTarget } : {}),
          ...(page.tabId === undefined ? {} : { tabId: page.tabId }) }
          : { type: "playlist-add", id: playlist.id, tracks }).then(() => {
          const message = options.nameInAddResult
            ? t("playlistPickerAddedTo").replace("$1", () => playlistName) : t("playlistPickerAdded");
          report(message, true);
        })
          .catch(error => { checkbox.checked = false; checkbox.disabled = false; report(formatAppError(error, "playlistPickerAddFailed")); });
      });
      const labelText = playlist.containsTrack ? t("playlistPickerAlreadyIn").replace("$1", () => playlistName) : playlistName;
      label.append(checkbox, document.createTextNode(labelText));
      list.append(label);
    }
  } catch (error) { report(formatAppError(error, "playlistPickerListFailed")); }
}
