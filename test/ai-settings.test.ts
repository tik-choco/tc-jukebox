// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiSettingsPanel, requestAiOrigin } from "../src/dashboard/ai-settings";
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
afterEach(() => { render(null, container); container.remove(); vi.unstubAllGlobals(); });

async function mount() {
  await act(async () => {
    render(h(AiSettingsPanel, { settings: defaultAiSettings, status: undefined, pending: false, send }), container);
  });
}
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find(item => item.textContent === text);
  if (!found) throw new Error(`Button missing ${text}`);
  return found;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

it("probes mistl once per settings opening and requires saving before using it", async () => {
  await mount();
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ target: "background", type: "ai-probe-mistl" });
  await click("使う");
  expect(send).not.toHaveBeenCalled();
  expect((container.querySelector('input[type="url"]') as HTMLInputElement).value).toBe(MISTL_BASE_URL);
  expect((container.querySelectorAll("select")[1] as HTMLSelectElement).value).toBe("dummy-model");
  expect(button("今すぐタグ付け").disabled).toBe(true);
  await click("AI の設定を保存");
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { ai: { ...defaultAiSettings, mode: "http", baseUrl: MISTL_BASE_URL, model: "dummy-model", apiKey: "" } } }, "AI の設定を保存しました。");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
});

it("requests an HTTPS origin from a click before saving and handles denial", async () => {
  request.mockResolvedValue(false);
  await act(async () => {
    render(h(AiSettingsPanel, { settings: { ...defaultAiSettings, mode: "http", baseUrl: "https://api.example.test:8443/v1", model: "dummy-model" }, status: undefined, pending: false, send }), container);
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
      status: { providers: [{ peerId: "<img src=x>", models: ["<script>dummy</script>"] }], lastSuccessAt: 1 }, pending: false, send,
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
    render(h(AiSettingsPanel, { settings: { ...defaultAiSettings, mode: "http", apiKey: "dummy-secret" }, status: undefined, pending: false, send }), container);
  });
  sendMessage.mockResolvedValue({ ok: true, models: ["dummy-second", "dummy-second", 1, "dummy-third"] });
  await click("モデル一覧を取得");
  expect(sendMessage.mock.calls[0][0]).toEqual({ target: "background", type: "ai-probe-mistl" });
  expect(sendMessage.mock.calls[1][0]).toEqual({ target: "background", type: "ai-models", baseUrl: MISTL_BASE_URL, apiKey: "dummy-secret" });
  expect([...container.querySelectorAll("select")[1].options].map(option => option.value)).toEqual(["", "dummy-second", "dummy-third"]);
});

it("needs no additional origin permission for loopback HTTP", async () => {
  expect(await requestAiOrigin(MISTL_BASE_URL)).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

it("saves the tagging switch independently of connection details and follows popup changes", async () => {
  const settings = { ...defaultAiSettings, mode: "room" as const, roomId: "dummy-room" };
  await act(async () => { render(h(AiSettingsPanel, { settings, taggingEnabled: true, status: undefined, pending: false, send }), container); });
  const toggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => { toggle.click(); });
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { aiTaggingEnabled: false } });
  expect(toggle.checked).toBe(false);
  expect(button("今すぐタグ付け").disabled).toBe(true);
  await act(async () => { render(h(AiSettingsPanel, { settings, taggingEnabled: false, status: undefined, pending: false, send }), container); });
  await act(async () => { render(h(AiSettingsPanel, { settings, taggingEnabled: true, status: undefined, pending: false, send }), container); });
  expect(toggle.checked).toBe(true);
  expect(button("今すぐタグ付け").disabled).toBe(false);
});
