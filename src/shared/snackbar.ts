export const SNACKBAR_MS = 8000;

/** Keep an empty live region mounted so assistive technology can announce updates. */
export function createSnackbar() {
  const element = document.createElement("div");
  element.className = "completion-snackbar snackbar";
  element.setAttribute("role", "status");
  element.setAttribute("aria-live", "polite");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dismiss = () => {
    clearTimeout(timer);
    element.replaceChildren();
  };
  return {
    element,
    dismiss,
    show(text: string) {
      dismiss();
      const message = document.createElement("span");
      message.className = "snackbar-message";
      message.textContent = text;
      element.append(message);
      timer = setTimeout(dismiss, SNACKBAR_MS);
    },
  };
}
