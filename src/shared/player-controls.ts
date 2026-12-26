import { localizedMessage as t } from "./localized-message";
import type { PlayerCommand, PlayerView } from "./messages";
import { Repeat, Repeat1, Shuffle } from "lucide";
import { createIcon } from "./icons";
import { isSleepTimerValue, SLEEP_MINUTES, type SleepTimerValue } from "./sleep-timer";

export function panelErrorMessage(error: NonNullable<PlayerView["panelError"]>) {
  return t(error === "embed" ? "panelEmbedFailed" : "embedOutputTheSidePanelIsClosed");
}

export type PlayerControlCommand = (cmd: PlayerCommand, value?: number) => void;

export function createPlaybackModes(command: PlayerControlCommand) {
  const element = document.createElement("div");
  element.className = "playback-modes";
  const repeat = document.createElement("button");
  const shuffle = document.createElement("button");
  for (const button of [repeat, shuffle]) { button.type = "button"; button.className = "playback-button"; }
  repeat.addEventListener("click", () => command("repeat"));
  shuffle.addEventListener("click", () => command("shuffle"));
  element.append(shuffle, repeat);
  return { element, update(state: PlayerView) {
    const mode = state.repeat ?? "off";
    repeat.replaceChildren(createIcon(mode === "one" ? Repeat1 : Repeat));
    repeat.setAttribute("aria-label", t("playerControlsRepeat1", mode === "off" ? t("playerControlsOff") : mode === "all" ? t("playerControlsAll") : t("playerControlsOneTrack")));
    repeat.setAttribute("aria-pressed", String(mode !== "off"));
    // A radio never wraps around: show repeat "all" as inactive, but keep the setting and the button usable.
    const inactive = mode === "all" && !!state.radio && !state.preview;
    repeat.classList.toggle("radio-inactive", inactive);
    if (inactive) {
      repeat.title = t("radioRepeatAllInactive");
      repeat.setAttribute("aria-description", t("radioRepeatAllInactive"));
    } else {
      repeat.removeAttribute("title");
      repeat.removeAttribute("aria-description");
    }
    if (!shuffle.firstChild) shuffle.append(createIcon(Shuffle));
    shuffle.setAttribute("aria-label", t("playerControlsShuffle"));
    shuffle.setAttribute("aria-pressed", String(!!state.shuffled));
    repeat.disabled = shuffle.disabled = !!state.preview;
  } };
}

export function createSleepControl(send: (value: SleepTimerValue) => void) {
  const element = document.createElement("div");
  element.className = "sleep-control";
  const label = document.createElement("label");
  const labelText = document.createElement("span");
  labelText.className = "sleep-control-label";
  labelText.textContent = t("playerControlsSleepTimer");
  label.append(labelText);
  const select = document.createElement("select");
  select.setAttribute("aria-label", t("playerControlsSleepTimer"));
  for (const [value, text] of [["", t("playerControlsOff")], ...SLEEP_MINUTES.map(n => [String(n), t("playerControlsAfter1Min", n)]), ["track-end", t("playerControlsEndOfCurrentTrack")]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    select.append(option);
  }
  const active = document.createElement("option");
  active.value = "active";
  active.textContent = t("playerControlsTimerRunning");
  active.disabled = true;
  active.hidden = true;
  select.append(active);
  select.addEventListener("change", () => {
    const value = select.value === "" ? null : select.value === "track-end" ? "track-end" : Number(select.value);
    if (isSleepTimerValue(value)) send(value);
  });
  label.append(select);
  const remaining = document.createElement("span");
  remaining.setAttribute("aria-live", "polite");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "text";
  cancel.textContent = t("playerControlsCancel");
  cancel.addEventListener("click", () => send(null));
  element.append(label, remaining, cancel);
  let timer: PlayerView["sleepTimer"];
  function tick() {
    const text = timer?.trackEnd ? t("playerControlsStopAfterTheCurrentTrack") : timer?.deadline
      ? t("playerControls1MinLeft", Math.max(0, Math.ceil((timer.deadline - Date.now()) / 60_000))) : "";
    if (remaining.textContent !== text) remaining.textContent = text;
    cancel.hidden = !timer;
  }
  const interval = setInterval(tick, 1000);
  tick();
  return { element, update(state: PlayerView) {
    timer = state.sleepTimer;
    select.value = timer?.trackEnd ? "track-end" : timer?.deadline ? "active" : "";
    tick();
  }, destroy() { clearInterval(interval); } };
}
