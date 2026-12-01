import type { Track } from "../core/types";
import { ArrowDown, ArrowUp, X, type IconNode } from "lucide";
import { createIcon } from "./icons";
import type { QueueRequest } from "./messages";

export function createQueueEditor(options: { request: (request: QueueRequest) => void }) {
  const element = document.createElement("section");
  element.className = "queue-editor";
  element.setAttribute("aria-label", "再生キュー");
  const heading = document.createElement("h2");
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "text";
  clear.textContent = "現在の曲を残して消去";
  clear.addEventListener("click", () => options.request({ type: "queue-clear", revision }));
  const list = document.createElement("ol");
  list.className = "queue";
  element.append(heading, clear, list);
  let signature = "";
  let revision: string | undefined;
  let dragging: number | undefined;
  let movedFocus: number | undefined;
  function update(tracks: Track[], queueIndex: number, nextRevision?: string) {
    revision = nextRevision;
    const nextSignature = JSON.stringify([tracks, queueIndex, revision]);
    if (nextSignature === signature) return;
    signature = nextSignature;
    dragging = undefined;
    heading.textContent = `再生キュー (${tracks.length}/500)`;
    clear.disabled = tracks.length === 0 || tracks.length === 1 && queueIndex >= 0;
    const focused = list.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    const focusIndex = movedFocus === undefined ? focused?.dataset.index : String(movedFocus);
    const focusAction = focused?.dataset.action;
    movedFocus = undefined;
    list.replaceChildren(...tracks.map((track, index) => {
      const row = document.createElement("li");
      row.draggable = true;
      row.addEventListener("dragstart", event => { dragging = index; event.dataTransfer?.setData("text/plain", String(index)); });
      row.addEventListener("dragover", event => { if (dragging !== undefined) event.preventDefault(); });
      row.addEventListener("drop", event => { event.preventDefault(); if (dragging !== undefined && dragging !== index) options.request({ type: "queue-move", from: dragging, to: index, revision: nextRevision }); dragging = undefined; });
      row.addEventListener("dragend", () => { dragging = undefined; });
      const button = (content: string | IconNode, action: string, label: string, run: () => void) => {
        const node = document.createElement("button");
        node.type = "button";
        node.className = "text";
        if (typeof content === "string") node.textContent = content;
        else node.append(createIcon(content));
        node.dataset.index = String(index);
        node.dataset.action = action;
        node.setAttribute("aria-label", label);
        node.addEventListener("click", run);
        row.append(node);
        return node;
      };
      const select = button(`${track.title} — ${track.artist}`, "select", `${track.title} を再生`, () => options.request({ type: "queue-select", index, revision: nextRevision }));
      select.setAttribute("aria-current", String(index === queueIndex));
      const move = (to: number) => { movedFocus = to; options.request({ type: "queue-move", from: index, to, revision: nextRevision }); };
      button(ArrowUp, "up", `${track.title} を上へ`, () => move(index - 1)).disabled = index === 0;
      button(ArrowDown, "down", `${track.title} を下へ`, () => move(index + 1)).disabled = index === tracks.length - 1;
      button(X, "remove", `${track.title} をキューから削除`, () => options.request({ type: "queue-remove", index, revision: nextRevision }));
      return row;
    }));
    if (focusIndex !== undefined && focusAction) {
      const nextFocus = list.querySelector<HTMLButtonElement>(`[data-index="${focusIndex}"][data-action="${focusAction}"]`);
      (nextFocus?.disabled ? list.querySelector<HTMLElement>(`[data-index="${focusIndex}"][data-action="select"]`) : nextFocus)?.focus();
    }
  }
  update([], -1);
  return { element, update };
}
