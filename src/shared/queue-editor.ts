import { localizedMessage as t } from "./localized-message";
import { playerTrackArtist } from "./ai-songs";
import type { Track } from "../core/types";
import { ArrowDown, ArrowUp, Radio, X, type IconNode } from "lucide";
import { createIcon } from "./icons";
import type { PlayerView, QueueRequest } from "./messages";
import { radioName } from "./radio";

/** `stopRadio` adds a stop button to the radio status shown while a radio is playing. */
export function createQueueEditor(options: { request: (request: QueueRequest) => void; stopRadio?: () => void }) {
  const element = document.createElement("section");
  element.className = "queue-editor";
  element.setAttribute("aria-label", t("queueDialogPlaybackQueue"));
  const heading = document.createElement("h2");
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "text";
  clear.textContent = t("queueEditorClearExceptCurrentTrack");
  clear.addEventListener("click", () => options.request({ type: "queue-clear", revision }));
  const list = document.createElement("ol");
  list.className = "queue";
  const radioStatus = document.createElement("div");
  radioStatus.className = "radio-status";
  radioStatus.setAttribute("role", "group");
  radioStatus.hidden = true;
  const radioLabel = document.createElement("span");
  radioLabel.className = "radio-status-label";
  radioLabel.textContent = t("radioActive");
  const radioTitle = document.createElement("span");
  radioTitle.className = "radio-status-name";
  radioStatus.append(createIcon(Radio), radioLabel, radioTitle);
  if (options.stopRadio) {
    const stop = document.createElement("button");
    stop.type = "button";
    stop.className = "text motion-press";
    stop.textContent = t("radioStop");
    stop.addEventListener("click", () => options.stopRadio?.());
    radioStatus.append(stop);
  }
  element.append(heading, radioStatus, clear, list);
  let radioKey = "";
  /** Shows which radio fills this queue, or hides the status when none is playing. */
  function updateRadio(radio: PlayerView["radio"]) {
    const name = radio ? radioName(radio.seed) : "";
    const key = radio ? `${radio.startedAt}:${name}` : "";
    if (key === radioKey) return;
    radioKey = key;
    radioStatus.hidden = !radio;
    radioTitle.textContent = name;
    if (radio) radioStatus.setAttribute("aria-label", t("radioActiveLabel", name));
    else radioStatus.removeAttribute("aria-label");
  }
  let signature = "";
  let revision: string | undefined;
  let dragging: number | undefined;
  let movedFocus: number | undefined;
  function update(tracks: Track[], queueIndex: number, nextRevision?: string, radio?: PlayerView["radio"]) {
    revision = nextRevision;
    updateRadio(radio);
    const nextSignature = JSON.stringify([tracks, queueIndex, revision]);
    if (nextSignature === signature) return;
    signature = nextSignature;
    dragging = undefined;
    heading.textContent = t("queueEditorPlaybackQueue1500", tracks.length);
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
      const select = button(`${track.title} — ${playerTrackArtist(track)}`, "select", t("homePlayCard", track.title), () => options.request({ type: "queue-select", index, revision: nextRevision }));
      select.setAttribute("aria-current", String(index === queueIndex));
      const move = (to: number) => { movedFocus = to; options.request({ type: "queue-move", from: index, to, revision: nextRevision }); };
      button(ArrowUp, "up", t("queueEditorMove1Up", track.title), () => move(index - 1)).disabled = index === 0;
      button(ArrowDown, "down", t("queueEditorMove1Down", track.title), () => move(index + 1)).disabled = index === tracks.length - 1;
      button(X, "remove", t("queueEditorRemove1FromQueue", track.title), () => options.request({ type: "queue-remove", index, revision: nextRevision }));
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
