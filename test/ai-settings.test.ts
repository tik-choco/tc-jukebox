// @vitest-environment happy-dom
import { answerDialog } from "./confirm-fixture";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiSettingsPanel, requestAiOrigin } from "../src/dashboard/ai-settings";
import { aiTarget } from "../src/shared/ai-consent";
import { defaultAiSettings, MISTL_BASE_URL } from "../src/shared/ai-config";

let container: HTMLDivElement;
let sendMessage: ReturnType<typeof vi.fn>;
let request: ReturnType<typeof vi.fn>;
const send = vi.fn().mockResolvedValue(true);

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  send.mockClear();
  sendMessage = vi.fn().mockResolvedValue({ ok: true, models: ["dummy-model"] });
  request = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("chrome", { runtime: { sendMessage }, permissions: { request } });
});
afterEach(() => { render(null, container); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function mount() {
  await act(async () => {
    render(h(AiSettingsPanel, { settings: defaultAiSettings, status: undefined, pending: false, consentPending: false, send }), container);
  });
}
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find(item => item.textContent === text);
  if (!found) throw new Error(`Button missing ${text}`);
  return found;
}
async function click(text: string, accepted = true) {
  await act(async () => {
    button(text).click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  if (document.querySelector("dialog")) await answerDialog(accepted);
}

it("does not contact an AI endpoint when settings open", async () => {
  await mount();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("requests an HTTPS origin from a click before saving and handles denial", async () => {
  request.mockResolvedValue(false);
  await act(async () => {
    render(h(AiSettingsPanel, { settings: { ...defaultAiSettings, mode: "http", baseUrl: "https://api.example.test:8443/v1", model: "dummy-model" }, status: undefined, pending: false, consentPending: false, send }), container);
  });
  await click("AI の設定を保存");
  expect(request).toHaveBeenCalledWith({ origins: ["https://api.example.test/*"] });
  expect(send).not.toHaveBeenCalled();
  expect(container.textContent).toContain("API への接続権限が許可されませんでした。");
});

it("renders provider strings as text and sends manual tagging only when enabled", async () => {
  await act(async () => {
    render(h(AiSettingsPanel, {
      settings: { ...defaultAiSettings, mode: "room", roomId: "dummy-room" },
      status: { providers: [{ peerId: "<img src=x>", models: ["<script>dummy</script>"] }], lastSuccessAt: 1 }, pending: false, consentPending: false, send,
    }), container);
  });
  expect(container.querySelector("img, script")).toBeNull();
  expect(container.textContent).toContain("<img src=x>");
  expect(container.textContent).toContain("<script>dummy</script>");
  await click("今すぐタグ付け");
  expect(send).toHaveBeenCalledWith({ type: "ai-tag-now" }, "タグ付けを開始しました。");
});

it("uses the model list returned by background and keeps API keys out of the probe", async () => {
  await act(async () => {
    render(h(AiSettingsPanel, { settings: { ...defaultAiSettings, mode: "http", apiKey: "dummy-secret" }, status: undefined, pending: false, consentPending: false, send }), container);
  });
  sendMessage.mockResolvedValue({ ok: true, models: ["dummy-second", "dummy-second", 1, "dummy-third"] });
  await click("モデル一覧を取得");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(sendMessage.mock.calls[0][0]).toEqual({ target: "background", type: "ai-models", baseUrl: MISTL_BASE_URL, apiKey: "dummy-secret", consent: true });
  expect([...container.querySelectorAll("select")[1].options].map(option => option.value)).toEqual(["", "dummy-second", "dummy-third"]);
});

it("needs no additional origin permission for loopback HTTP", async () => {
  expect(await requestAiOrigin(MISTL_BASE_URL)).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

it("contacts no endpoint and requests no origin when model retrieval is cancelled", async () => {
  await act(async () => {
    render(h(AiSettingsPanel, { settings: { ...defaultAiSettings, mode: "http", baseUrl: "https://dummy.example/v1" }, status: undefined, pending: false, consentPending: false, send }), container);
  });
  await click("モデル一覧を取得", false);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("saves the tagging switch independently of connection details and follows popup changes", async () => {
  const settings = { ...defaultAiSettings, mode: "room" as const, roomId: "dummy-room" };
  await act(async () => { render(h(AiSettingsPanel, { settings, taggingEnabled: true, status: undefined, pending: false, consentPending: false, send }), container); });
  const toggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => { toggle.click(); });
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { aiTaggingEnabled: false } });
  expect(toggle.getAttribute("role")).toBe("switch");
  expect(toggle.checked).toBe(false);
  expect(button("今すぐタグ付け").disabled).toBe(true);
  await act(async () => { render(h(AiSettingsPanel, { settings, taggingEnabled: false, status: undefined, pending: false, consentPending: false, send }), container); });
  await act(async () => { render(h(AiSettingsPanel, { settings, taggingEnabled: true, status: undefined, pending: false, consentPending: false, send }), container); });
  expect(toggle.checked).toBe(true);
  expect(button("今すぐタグ付け").disabled).toBe(false);
});

it("asks before activating a target and asks again for a changed model", async () => {
  const settings = { ...defaultAiSettings, mode: "room" as const, roomId: "dummy-room", model: "dummy-model" };
  const show = async (aiConsent?: { at: number; target: string }) => act(async () => {
    render(h(AiSettingsPanel, { settings, aiConsent, consentPending: false, status: undefined, pending: false, send }), container);
  });
  await show();
  await click("AI の設定を保存", false);
  expect(send).not.toHaveBeenCalled();
  await click("AI の設定を保存");
  expect(document.querySelector("dialog")).toBeNull();
  expect(send).toHaveBeenLastCalledWith({ type: "settings-update", settings: { ai: settings }, confirmAi: true }, expect.any(String));
  await show({ at: 1, target: aiTarget(settings) });
  await click("AI の設定を保存");
  expect(document.querySelector("dialog")).toBeNull();
  const model = [...container.querySelectorAll("input")].find(input => input.maxLength === 200)!;
  await act(async () => { model.value = "dummy-other"; model.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => { button("AI の設定を保存").click(); });
  expect(document.querySelector("dialog")?.textContent).toContain("dummy-other");
  await answerDialog(false);
});

it("lets the user reveal and immediately delete a stored API key", async () => {
  const settings = { ...defaultAiSettings, mode: "http" as const, model: "dummy-model", apiKey: "dummy-key" };
  await act(async () => { render(h(AiSettingsPanel, { settings, consentPending: false, status: undefined, pending: false, send }), container); });
  expect(container.textContent).toContain("キーはこのブラウザーのプロファイル内に暗号化されずに保存されます");
  const key = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await click("表示");
  expect(key.type).toBe("text");
  await click("削除");
  expect(key.value).toBe("");
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { ai: { ...settings, apiKey: "" } } }, expect.any(String));
});

it("disables network controls until onboarding is completed", async () => {
  await act(async () => { render(h(AiSettingsPanel, { settings: { ...defaultAiSettings, mode: "http" }, status: undefined, pending: false, send }), container); });
  expect(button("モデル一覧を取得").disabled).toBe(true);
  expect(button("AI の設定を保存").disabled).toBe(true);
  expect(sendMessage).not.toHaveBeenCalled();
});
