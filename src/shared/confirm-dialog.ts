import { localizedMessage as t } from "../shared/localized-message";
export interface ConfirmOptions {
  title: string;
  description?: string;
  sections?: { title: string; items: string[] }[];
  confirmLabel: string;
  danger?: boolean;
  onConfirm?: () => Promise<boolean>;
}

/** Uses text nodes for all content, including provider names and user prompts. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const dialog = document.createElement("dialog");
  dialog.className = "confirm-dialog glass";
  const title = document.createElement("h2");
  title.id = `confirm-${crypto.randomUUID()}`;
  title.textContent = options.title;
  dialog.setAttribute("aria-labelledby", title.id);
  dialog.append(title);
  if (options.description) {
    const description = document.createElement("p");
    description.textContent = options.description;
    description.id = `${title.id}-description`;
    dialog.setAttribute("aria-describedby", description.id);
    dialog.append(description);
  }
  for (const section of options.sections ?? []) {
    const heading = document.createElement("h3");
    heading.textContent = section.title;
    const list = document.createElement("ul");
    for (const item of section.items) {
      const row = document.createElement("li");
      row.textContent = item;
      list.append(row);
    }
    dialog.append(heading, list);
  }
  const actions = document.createElement("div");
  actions.className = "confirm-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "text";
  cancel.textContent = t("commonCancel");
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.textContent = options.confirmLabel;
  // HIG: a destructive choice must stand out clearly, so it uses the filled error style instead of a pale text button on glass.
  confirm.className = options.danger ? "filled danger" : "text";
  actions.append(cancel, confirm);
  dialog.append(actions);
  document.body.append(dialog);
  return new Promise(resolve => {
    let settled = false;
    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      if (previous?.isConnected) previous.focus();
      resolve(accepted);
    };
    cancel.addEventListener("click", () => finish(false));
    confirm.addEventListener("click", () => {
      if (!options.onConfirm) return finish(true);
      confirm.disabled = true;
      try { void options.onConfirm().then(finish, () => finish(false)); }
      catch { finish(false); }
    });
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(false); });
    dialog.addEventListener("close", () => finish(false));
    dialog.showModal();
    cancel.focus({ preventScroll: true });
    dialog.scrollTop = 0;
  });
}
