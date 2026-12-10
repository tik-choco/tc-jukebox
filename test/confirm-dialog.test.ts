// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { confirmDialog } from "../src/shared/confirm-dialog";
import { confirmAiModels, confirmAiUse } from "../src/shared/ai-consent";
import { defaultAiSettings } from "../src/shared/ai-config";

afterEach(() => { document.body.replaceChildren(); });

it("opens a labelled modal, focuses cancel, confirms danger, and restores focus", async () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const result = confirmDialog({ title: "削除しますか", description: "音声を削除します。", confirmLabel: "削除する", danger: true });
  const dialog = document.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  expect(dialog.getAttribute("aria-labelledby")).toBe(dialog.querySelector("h2")!.id);
  expect(document.activeElement?.textContent).toBe("キャンセル");
  dialog.querySelector<HTMLButtonElement>(".danger")!.click();
  expect(await result).toBe(true);
  expect(document.querySelector("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it.each(["button", "escape", "close"])("cancels through %s and returns focus", async method => {
  const opener = document.createElement("button");
  document.body.append(opener); opener.focus();
  const result = confirmDialog({ title: "送信しますか", confirmLabel: "送信する" });
  const dialog = document.querySelector("dialog")!;
  if (method === "button") dialog.querySelector<HTMLButtonElement>("button")!.click();
  else if (method === "escape") dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  else dialog.close();
  expect(await result).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it("preserves all AI disclosure information and renders external strings as text", async () => {
  const result = confirmAiUse({ ...defaultAiSettings, mode: "http", baseUrl: "https://dummy.example/v1", model: "<img src=x>", apiKey: "dummy-key" });
  const dialog = document.querySelector("dialog")!;
  expect([...dialog.querySelectorAll("h3")].map(node => node.textContent)).toEqual(["送り先", "送る内容", "目的"]);
  for (const text of ["https://dummy.example/v1", "<img src=x>", "API キー", "動画タイトルとチャンネル名", "表示名と上位タグ", "確認画面で表示するプロンプト", "曲名の解析、タグの補完、ミックスの構成、プレイリストの作成、作曲",
    "プレイリスト作成では入力した文章", "プレイリスト作成と作曲は、毎回送る前に確認画面を出します。"]) expect(dialog.textContent).toContain(text);
  expect(dialog.querySelector("img")).toBeNull();
  dialog.querySelector<HTMLButtonElement>("button")!.click();
  expect(await result).toBe(false);
});

it("keeps the API-key and connection-check disclosures for fetching models", async () => {
  const result = confirmAiModels("https://dummy.example/v1");
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("入力した API キーを接続先に送ります。");
  expect(dialog.textContent).toContain("モデル一覧の取得と接続確認");
  const confirm = [...dialog.querySelectorAll<HTMLButtonElement>(".confirm-actions button.text")].at(-1)!;
  expect(confirm.textContent).not.toBe("キャンセル");
  confirm.click();
  expect(await result).toBe(true);
});
