import { act } from "preact/test-utils";

export async function answerDialog(accepted: boolean) {
  await act(async () => {
    const dialog = document.querySelector("dialog");
    if (!dialog) throw new Error("Confirmation dialog missing");
    dialog.querySelectorAll<HTMLButtonElement>(".confirm-actions button")[accepted ? 1 : 0].click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
