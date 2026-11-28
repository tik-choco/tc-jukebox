import type { Track } from "../core/types";
import { playlistTrackSnapshot } from "./playlist-track";

interface PickerPlaylist { id: string; name: string; containsTrack: boolean }
type PickerTarget = Track[] | { page: true; trackId: string };
interface PickerOptions {
  notify?(message: string): void;
  animate?(node: HTMLElement): void;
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
  backdrop.className = "playlist-picker";
  backdrop.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--overlay);box-sizing:border-box;color:var(--text);font:var(--font-body)/var(--line-height) var(--font-system)";
  const dialog = document.createElement("section");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "プレイリストに追加");
  dialog.style.cssText = "width:290px;max-width:100%;max-height:80vh;overflow:auto;padding:14px;background:var(--surface-raised);border:1px solid var(--border);border-radius:var(--radius-card);box-sizing:border-box";
  const heading = document.createElement("strong");
  heading.textContent = "プレイリストに追加";
  const list = document.createElement("div");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.id = "playlist-picker-status";
  status.textContent = "読み込み中…";
  const form = document.createElement("form");
  const name = document.createElement("input");
  name.type = "text";
  name.maxLength = 80;
  name.placeholder = "名前（空でも作成できます）";
  name.setAttribute("aria-label", "新しいプレイリストの名前");
  name.style.cssText = "width:100%;box-sizing:border-box;padding:8px;margin:8px 0;color:inherit;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-control);font:inherit";
  const create = document.createElement("button");
  create.type = "submit";
  create.className = "primary";
  create.setAttribute("aria-describedby", status.id);
  create.textContent = "新しいプレイリストを作成";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "閉じる";
  for (const button of [create, close]) button.style.cssText = "padding:7px 9px;margin:12px 12px 0 0;font:inherit";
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
    if (!reply?.ok) throw new Error(reply?.error ?? "操作に失敗しました。");
    return reply;
  };
  const report = (message: string) => { status.textContent = message; options.notify?.(message); };
  form.addEventListener("submit", event => {
    event.preventDefault();
    create.disabled = true;
    create.textContent = "作成しています…";
    status.textContent = "プレイリストを作成しています…";
    void request(page ? { type: "playlist-create-page", name: name.value, trackId: page.trackId }
      : { type: "playlist-create", name: name.value, tracks }).then(() => {
      report("プレイリストを作成しました。");
      finish();
    }).catch(error => { report(error instanceof Error ? error.message : "作成に失敗しました。"); create.disabled = false; create.textContent = "新しいプレイリストを作成"; });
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
    status.textContent = playlists.length ? "" : "プレイリストを作成してください。";
    for (const playlist of playlists) {
      const label = document.createElement("label");
      label.style.cssText = "display:flex;align-items:center;gap:12px;padding:8px 0;min-height:var(--target-size);overflow-wrap:anywhere";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = playlist.containsTrack;
      checkbox.disabled = checkbox.checked;
      checkbox.addEventListener("change", () => {
        checkbox.disabled = true;
        void request(page ? { type: "playlist-add-page", id: playlist.id, trackId: page.trackId }
          : { type: "playlist-add", id: playlist.id, tracks }).then(() => report("プレイリストに追加しました。"))
          .catch(error => { checkbox.checked = false; checkbox.disabled = false; report(error instanceof Error ? error.message : "追加に失敗しました。"); });
      });
      const labelText = `${playlist.name || "無題のプレイリスト"}${playlist.containsTrack ? "（すでに入っています）" : ""}`;
      label.append(checkbox, document.createTextNode(labelText));
      list.append(label);
    }
  } catch (error) { report(error instanceof Error ? error.message : "一覧を読み込めませんでした。"); }
}
