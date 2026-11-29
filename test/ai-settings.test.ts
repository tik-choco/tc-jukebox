// @vitest-environment happy-dom
import { answerDialog } from "./confirm-fixture";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiSettingsPanel, requestAiOrigin } from "../src/dashboard/ai-settings";
import { aiTarget } from "../src/shared/ai-consent";
import { emptyAiLocalSettings, MISTL_BASE_URL, migrateAiSettings } from "../src/shared/ai-config";
import { emptyLlmConfig } from "@tik-choco/mistai/llm-config";

let container: HTMLDivElement;
let sendMessage: ReturnType<typeof vi.fn>;
let request: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
const send = vi.fn().mockResolvedValue(true);
const httpConfig = (baseUrl = MISTL_BASE_URL) => migrateAiSettings({ mode: "http", baseUrl, model: "dummy-model", apiKey: "dummy-key" });
const roomConfig = () => migrateAiSettings({ mode: "room", roomId: "dummy-room", model: "dummy-model" });

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  send.mockClear();
  sendMessage = vi.fn().mockResolvedValue({ ok: true, models: ["dummy-second"] });
  request = vi.fn().mockResolvedValue(true);
  fetchMock = vi.fn().mockRejectedValue(new Error("Unexpected request"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("chrome", { runtime: { sendMessage }, permissions: { request, contains: vi.fn().mockResolvedValue(true) } });
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
});
afterEach(() => { render(null, container); container.remove(); document.querySelectorAll("dialog").forEach(dialog => dialog.remove()); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function mount(settings = emptyLlmConfig(), extra = {}) {
  await act(async () => { render(h(AiSettingsPanel, { settings, localSettings: emptyAiLocalSettings(), status: undefined, pending: false, consentPending: false, send, ...extra }), container); });
}
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find(item => item.textContent === text);
  if (!found) throw new Error(`Button missing ${text}`);
  return found;
}
async function click(text: string, accepted = true) {
  await act(async () => { button(text).click(); await new Promise(resolve => setTimeout(resolve, 0)); });
  if (document.querySelector("dialog")) await answerDialog(accepted);
}

it("renders Japanese mistai tabs without contacting endpoints or reading a stale catalog", async () => {
  localStorage.setItem("tc-shared-llm-config-v1", JSON.stringify(httpConfig("https://dummy.example/v1")));
  await mount(httpConfig());
  expect([...container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(["接続", "タスク", "共有"]);
  expect(fetchMock).not.toHaveBeenCalled(); expect(sendMessage).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("uses the confirmed model catalog returned by background, preserving revision", async () => {
  const config = httpConfig(); await mount(config);
  await click("モデル一覧を取得");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "ai-models", baseUrl: MISTL_BASE_URL, apiKey: "dummy-key", consent: true, aiRevision: config.updatedAt });
  expect(request).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  expect(container.textContent).toContain("1 件のモデルを取得しました。");
});

it("cancelling catalog consent avoids permission requests and endpoint calls", async () => {
  await mount(httpConfig("https://dummy.example/v1"));
  await click("モデル一覧を取得", false);
  expect(request).not.toHaveBeenCalled(); expect(sendMessage).not.toHaveBeenCalled();
});

it("requests HTTPS permission from the confirmation click before catalog transmission", async () => {
  const config = httpConfig("https://dummy.example/v1"); await mount(config);
  await act(async () => { button("モデル一覧を取得").click(); });
  expect(request).not.toHaveBeenCalled();
  await answerDialog(true);
  expect(request).toHaveBeenCalledWith({ origins: ["https://dummy.example/*"] });
  expect(request.mock.invocationCallOrder[0]).toBeLessThan(sendMessage.mock.invocationCallOrder[0]);
});

it("permission denial prevents catalog transmission", async () => {
  request.mockResolvedValue(false); await mount(httpConfig("https://dummy.example/v1"));
  await click("モデル一覧を取得");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("saves canonical config and local tasks only after target consent", async () => {
  const config = roomConfig(); await mount(config);
  await click("AI の設定を保存", false); expect(send).not.toHaveBeenCalled();
  await click("AI の設定を保存");
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { ai: config, aiLocal: emptyAiLocalSettings() }, aiApprovals: [aiTarget(config)], aiRevision: config.updatedAt }, expect.any(String));
});

it("retains existing consent and commits without another dialog", async () => {
  const config = roomConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("AI の設定を保存");
  expect(document.querySelector("dialog")).toBeNull();
  expect(send.mock.calls[0][0].aiApprovals).toEqual([]);
});

it("rejects a changed destination after the consent dialog closes", async () => {
  const config = roomConfig(); await mount(config);
  await act(async () => { button("AI の設定を保存").click(); });
  const next = structuredClone(config); next.updatedAt = "dummy-new-revision";
  await mount(next);
  await answerDialog(true);
  expect(send).not.toHaveBeenCalled();
});

it("places task-specific settings and the tagging toggle on the Tasks tab", async () => {
  await mount(roomConfig()); await click("タスク");
  for (const label of ["タグ付け", "ミックスの曲選び", "AI 作曲", "曲名の候補"]) expect(container.textContent).toContain(label);
  const toggle = container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="AI タグ付け"]')!;
  await act(async () => { toggle.click(); });
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { aiTaggingEnabled: false } });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("shows an unsupported sharing explanation with no provider activation controls", async () => {
  await mount(roomConfig()); await click("共有");
  expect(container.textContent).toContain("モデル提供は未対応");
  expect(container.querySelector(".sharing-room-toggle")).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
});

it("offers offscreen room advertisements without persisting them as config edits", async () => {
  const config = roomConfig();
  await mount(config, { status: { providers: [], rooms: { "dummy-room": { roomStatus: "online", providers: [{ peerId: "dummy-peer", models: ["dummy-advertised"] }] } } }, aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク");
  await act(async () => { container.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click(); });
  expect(document.body.textContent).toContain("dummy-advertised");
  expect(config.providers[0].models).toEqual(["dummy-model"]);
  await click("AI の設定を保存");
  expect(send.mock.calls[0][0].settings.ai.providers[0].models).toEqual(["dummy-model"]);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("adds mistl locally without sending keys or contacting it", async () => {
  await mount(); await click("この端末の mistl を追加");
  expect(container.textContent).toContain("mistl (この端末)");
  expect(sendMessage).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
});

it("detects mistl only after confirmation and sends no configured API key", async () => {
  const config = httpConfig(); await mount(config);
  await click("この端末の mistl を検出", false);
  expect(sendMessage).not.toHaveBeenCalled();
  await click("この端末の mistl を検出");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "ai-probe-mistl", consent: true, aiRevision: config.updatedAt });
  expect(container.textContent).toContain("mistl を検出しました");
});

it("retains staged edits on unrelated storage refreshes with the same AI revision", async () => {
  const config = emptyLlmConfig(); await mount(config);
  await click("この端末の mistl を追加");
  await mount(structuredClone(config));
  expect(container.textContent).toContain("mistl (この端末)");
  expect(send).not.toHaveBeenCalled();
});

it("keeps keys removable before onboarding without enabling or contacting AI", async () => {
  const config = httpConfig(); await mount(config, { consentPending: true });
  const remove = [...container.querySelectorAll("button")].find(element => element.textContent?.endsWith("の API キーを削除"))!;
  expect(remove.disabled).toBe(false);
  await act(async () => { remove.click(); });
  const saved = send.mock.calls[0][0];
  expect(saved.settings.ai.providers[0].apiKey).toBe("");
  expect(saved.aiRevision).toBe(config.updatedAt);
  expect(request).not.toHaveBeenCalled(); expect(sendMessage).not.toHaveBeenCalled();
});

it("needs no additional origin permission for loopback HTTP", async () => {
  expect(await requestAiOrigin(MISTL_BASE_URL)).toBe(true); expect(request).not.toHaveBeenCalled();
});

it("disables settings until onboarding is complete", async () => {
  await mount(httpConfig(), { consentPending: true });
  expect(container.querySelector("fieldset")?.disabled).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled(); expect(sendMessage).not.toHaveBeenCalled();
});

it("routes mistai ModelRefreshButton clicks through confirmation, host permissions, and background without global fetch or localStorage writes", async () => {
  const config = httpConfig("https://dummy.example/v1");
  await mount(config);
  const fetchBtn = container.querySelector<HTMLButtonElement>(".http-header-status .model-fetch-button")!;
  expect(fetchBtn).not.toBeNull();
  await act(async () => { fetchBtn.click(); });
  expect(sendMessage).not.toHaveBeenCalled();
  await answerDialog(false);
  expect(request).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("取得失敗");

  await act(async () => { fetchBtn.click(); });
  await answerDialog(true);
  expect(request).toHaveBeenCalledWith({ origins: ["https://dummy.example/*"] });
  expect(sendMessage).toHaveBeenCalledWith({
    target: "background", type: "ai-models", baseUrl: "https://dummy.example/v1", apiKey: "dummy-key", consent: true, aiRevision: config.updatedAt,
  });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  expect(container.textContent).toContain("1 件のモデルを取得しました。");
});

it("handles room ModelRefreshButton clicks without calling fetch or consumer connect", async () => {
  const config = roomConfig();
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク");
  await act(async () => { container.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click(); });
  const roomRefreshBtn = document.body.querySelector<HTMLButtonElement>(".model-picker-two-pane .model-fetch-button");
  expect(roomRefreshBtn).not.toBeNull();
  await act(async () => { roomRefreshBtn!.click(); });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
});
