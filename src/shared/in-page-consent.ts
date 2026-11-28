export const inPagePlaybackExplanation = "ページ内で再生すると、見ているページのドメイン (例: example.com) が YouTube に伝わる場合があります。ページの URL や内容は送りません。サイドパネルで再生すれば伝わりません。";

/** ページのスクリプトによる合成クリック (element.click() / dispatchEvent) では同意しない。テストからだけ差し替える。 */
export const consentInput = { isTrusted: (event: Event): boolean => event.isTrusted };

export function confirmInPagePlayback(root: ShadowRoot): Promise<boolean> {
  const existing = root.querySelector<HTMLElement>(".in-page-consent");
  if (existing) {
    existing.querySelector<HTMLButtonElement>("button")?.focus();
    return Promise.resolve(false);
  }
  return new Promise(resolve => {
    const previous = root.activeElement ?? document.activeElement;
    const backdrop = document.createElement("div");
    backdrop.className = "in-page-consent";
    backdrop.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:#0008;box-sizing:border-box;font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#f2f2f5";
    const dialog = document.createElement("section");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "ページ内再生の確認");
    dialog.setAttribute("aria-describedby", "in-page-consent-explanation");
    dialog.style.cssText = "width:400px;max-width:100%;max-height:90vh;overflow:auto;padding:20px;background:#24242b;border:1px solid #484852;border-radius:12px;box-shadow:0 8px 32px #0005;box-sizing:border-box";
    const explanation = document.createElement("p");
    explanation.id = "in-page-consent-explanation";
    explanation.textContent = inPagePlaybackExplanation;
    explanation.style.cssText = "margin:0 0 16px";
    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap";
    const cancel = document.createElement("button");
    const confirm = document.createElement("button");
    cancel.textContent = "キャンセル";
    confirm.textContent = "ページ内で再生する";
    for (const button of [cancel, confirm]) {
      button.type = "button";
      button.style.cssText = "appearance:none;border:1px solid #686875;border-radius:8px;background:#34343e;color:#f2f2f5;font:inherit;padding:8px 12px;cursor:pointer";
    }
    const finish = (accepted: boolean) => {
      backdrop.remove();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      resolve(accepted);
    };
    cancel.addEventListener("click", () => finish(false));
    confirm.addEventListener("click", event => { if (consentInput.isTrusted(event)) finish(true); });
    backdrop.addEventListener("click", event => {
      event.stopPropagation();
      if (event.target === backdrop) finish(false);
    });
    backdrop.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
      if (event.key === "Tab") {
        event.preventDefault();
        (root.activeElement === cancel ? confirm : cancel).focus();
      }
    });
    actions.append(cancel, confirm);
    dialog.append(explanation, actions);
    backdrop.append(dialog);
    root.append(backdrop);
    cancel.focus();
  });
}
