import { localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import type { Settings } from "../shared/storage";

/** The same saved playback choice exposed by the popup. */
export function createPlaybackTarget(notify: (message: string) => void) {
  const section = document.createElement("section");
  section.className = "playback-setting";
  const label = document.createElement("span");
  label.id = "playback-target-label";
  label.textContent = t("dashboardPlaybackMethod");
  const group = document.createElement("div");
  group.className = "segmented";
  group.setAttribute("role", "group");
  group.setAttribute("aria-labelledby", label.id);
  const errorMessage = document.createElement("p");
  errorMessage.setAttribute("role", "alert");
  errorMessage.hidden = true;
  function showError(message: string) {
    errorMessage.textContent = message;
    errorMessage.hidden = false;
  }
  const buttons = new Map<"tab" | "panel", HTMLButtonElement>();
  let pending = false;
  function reflect(target: unknown) {
    for (const [value, button] of buttons) button.setAttribute("aria-pressed", String(value === (target === "panel" ? "panel" : "tab")));
  }
  for (const [value, text] of [["tab", t("playerBarYouTubeTab")], ["panel", t("dashboardPlaybackPanel")]] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    if (value === "tab") button.setAttribute("aria-label", t("dashboardPlaybackTab"));
    button.addEventListener("click", async () => {
      if (pending) return;
      pending = true;
      group.setAttribute("aria-busy", "true");
      for (const control of buttons.values()) control.disabled = true;
      try {
        const reply = await chrome.runtime.sendMessage({ target: "background", type: "settings-update", settings: { playbackTarget: value } });
        if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "popupNoReply") : t("popupNoReply"));
        reflect(value);
        errorMessage.textContent = "";
        errorMessage.hidden = true;
      } catch (error) {
        showError(formatAppError(error, "playbackTargetCouldNotSaveThePlaybackMethod"));
      } finally {
        pending = false;
        group.removeAttribute("aria-busy");
        for (const control of buttons.values()) control.disabled = false;
        button.focus();
      }
    });
    buttons.set(value, button);
    group.append(button);
  }
  const hint = document.createElement("p");
  hint.className = "description";
  hint.textContent = t("dashboardPlaybackPrivacy");
  section.append(label, group, hint, errorMessage);
  reflect(undefined);
  void chrome.storage.local.get<{ settings?: Partial<Settings> }>("settings").then(data => reflect(data.settings?.playbackTarget)).catch(() => {
    notify(t("playbackTargetCouldNotLoadThePlaybackMethodReopenThe"));
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) {
      const settings = changes.settings.newValue as Partial<Settings> | undefined;
      reflect(settings?.playbackTarget);
    }
  });
  return section;
}
