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
let contains: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
const send = vi.fn().mockResolvedValue(true);
const onSaved = vi.fn();
let savedRevision: number;
const httpConfig = (baseUrl = MISTL_BASE_URL) => migrateAiSettings({ mode: "http", baseUrl, model: "dummy-model", apiKey: "dummy-key" });
const roomConfig = () => migrateAiSettings({ mode: "room", roomId: "dummy-room", model: "dummy-model" });

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  send.mockClear(); onSaved.mockClear(); savedRevision = 0;
  sendMessage = vi.fn().mockImplementation(async message => message.type === "settings-update"
    ? { ok: true, aiRevision: `saved-${++savedRevision}`, aiConsent: { at: 1, target: aiTarget(message.settings.ai) } }
    : { ok: true, models: ["dummy-second"] });
  request = vi.fn().mockResolvedValue(true);
  contains = vi.fn().mockResolvedValue(true);
  fetchMock = vi.fn().mockRejectedValue(new Error("Unexpected request"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("chrome", { runtime: { id: "cchepdchomekhaciimneaklbbkkjcghi", sendMessage }, permissions: { request, contains } });
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
});
afterEach(() => { render(null, container); container.remove(); document.querySelectorAll("dialog").forEach(dialog => dialog.remove()); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function mount(settings = emptyLlmConfig(), extra = {}) {
  await act(async () => { render(h(AiSettingsPanel, { settings, localSettings: emptyAiLocalSettings(), status: undefined, pending: false, consentPending: false, send, onSaved, ...extra }), container); });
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
  expect([...container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(["接続", "タスク"]);
  expect(fetchMock).not.toHaveBeenCalled(); expect(sendMessage).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ["empty", 0, 0, "タグ付けする曲はありません。"],
  ["running", 3, 1, "タグ付け中…"],
  ["completed", 3, 3, "タグ付けが完了しました。"],
  ["failed", 3, 1, "タグ付けに失敗しました。"],
] as const)("shows %s tagging status and processing counts", async (state, total, processed, message) => {
  await mount(httpConfig(), { status: { providers: [], tagging: { state, total, processed } } });
  expect(container.querySelector(".ai-status")?.textContent).toContain(message);
  expect(container.querySelector(".ai-status")?.textContent).toContain(`対象 ${total} 件・処理済み ${processed} 件`);
});

it("requests manual tagging without a lasting start notice", async () => {
  const config = httpConfig();
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク");
  await click("今すぐタグ付け");
  expect(send).toHaveBeenCalledWith({ type: "ai-tag-now" });
});

it("uses the confirmed model catalog returned by background, preserving revision", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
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
  const config = httpConfig("https://dummy.example/v1"); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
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

function saves() { return sendMessage.mock.calls.map(([message]) => message).filter(message => message.type === "settings-update"); }
async function inputValue(input: HTMLInputElement, value: string) {
  await act(async () => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function commit(input: HTMLInputElement, value: string) {
  await act(async () => { input.focus(); });
  await inputValue(input, value);
  await act(async () => { input.blur(); await new Promise(resolve => setTimeout(resolve, 0)); });
}
async function providerInputs() {
  await act(async () => { container.querySelector<HTMLButtonElement>(".provider-card-summary")!.click(); });
  return [...container.querySelectorAll<HTMLInputElement>(".provider-field input")];
}
async function selectModel(name: string, model: string) {
  await act(async () => { container.querySelector<HTMLButtonElement>(`[data-picker-name="${name}"]`)!.click(); });
  const option = document.body.querySelector<HTMLButtonElement>(`button[data-model="${model}"]`);
  if (!option) throw new Error(`Model missing ${model}`);
  await act(async () => { option.click(); });
}
async function reasoning(value: string) {
  await act(async () => { container.querySelector<HTMLButtonElement>(".reasoning-trigger")!.click(); });
  await act(async () => { document.body.querySelector<HTMLButtonElement>(`.reasoning-option[data-value="${value}"]`)!.click(); });
}

it("has no save button and immediately saves a reasoning change without another consent", async () => {
  const config = roomConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  expect([...container.querySelectorAll("button")].some(item => item.textContent === "AI の設定を保存")).toBe(false);
  await click("タスク"); await reasoning("high");
  expect(document.querySelector("dialog.confirm-dialog")).toBeNull();
  expect(saves()).toHaveLength(1);
  expect(saves()[0]).toMatchObject({ aiRevision: config.updatedAt, aiApprovals: [], settings: { aiLocal: { tasks: { tagging: { reasoningEffort: "high" } } } } });
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it("saves a new model only after consent and coalesces the recent-model adapter write", async () => {
  const config = httpConfig(); config.providers[0].models!.push("dummy-second");
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク"); await selectModel("default-model", "dummy-second");
  expect(document.querySelector("dialog.confirm-dialog")?.textContent).toContain("AI への送信を有効にしますか");
  expect(saves()).toHaveLength(0);
  await answerDialog(true);
  expect(saves()).toHaveLength(1);
  expect(saves()[0]).toMatchObject({ aiRevision: config.updatedAt, settings: { ai: { defaultModel: { model: "dummy-second" } }, aiLocal: { recentModels: [{ model: "dummy-second" }] } } });
  expect(saves()[0].aiApprovals).toHaveLength(1);
});

it("cancelling model consent restores the subscribed config and recent models", async () => {
  const config = httpConfig(); config.providers[0].models!.push("dummy-second");
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク"); await selectModel("default-model", "dummy-second");
  await answerDialog(false);
  expect(saves()).toHaveLength(0);
  expect(container.querySelector('[data-picker-name="default-model"]')?.textContent).toContain("dummy-model");
  await reasoning("low");
  expect(saves()[0].settings.aiLocal.recentModels).toEqual([]);
  expect(saves()[0].settings.ai.defaultModel).toEqual(config.defaultModel);
});

it("assigns a task to an already approved destination without another dialog", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク"); await selectModel("tagging", "dummy-model");
  expect(document.querySelector("dialog.confirm-dialog")).toBeNull();
  expect(saves()).toHaveLength(1);
  expect(saves()[0].settings.aiLocal.tasks.tagging.ref).toEqual(config.defaultModel);
});

it("rejects a stale revision when the consent dialog closes", async () => {
  const config = httpConfig(); config.providers[0].models!.push("dummy-second");
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク"); await selectModel("default-model", "dummy-second");
  const next = structuredClone(config); next.updatedAt = "external-revision";
  await mount(next, { aiConsent: { at: 1, target: aiTarget(config) } });
  await answerDialog(true);
  expect(saves()).toHaveLength(0);
  expect(container.querySelector('[data-picker-name="default-model"]')?.textContent).toContain("dummy-model");
});

it("keeps API-key input while typing and requests permission synchronously in the approval click", async () => {
  const config = httpConfig("https://dummy.example/v1");
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  const inputs = await providerInputs(); const key = inputs[2];
  await act(async () => { key.focus(); });
  for (const value of ["new", "new-key", "new-key-value"]) await inputValue(key, value);
  expect(key.value).toBe("new-key-value");
  expect(saves()).toHaveLength(0); expect(request).not.toHaveBeenCalled();
  expect(document.querySelector("dialog.confirm-dialog")).toBeNull();
  await act(async () => { key.blur(); });
  expect(document.querySelectorAll("dialog.confirm-dialog")).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
  let clicking = false;
  request.mockImplementation(() => { expect(clicking).toBe(true); return Promise.resolve(true); });
  await act(async () => {
    clicking = true;
    document.querySelector<HTMLButtonElement>("dialog.confirm-dialog .confirm-actions button:last-child")!.click();
    clicking = false;
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(request).toHaveBeenCalledWith({ origins: ["https://dummy.example/*"] });
  expect(saves()).toHaveLength(1);
  expect(saves()[0].settings.ai.providers[0].apiKey).toBe("new-key-value");
});

it("restores a cancelled API-key change through the store subscription", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  const inputs = await providerInputs(); await commit(inputs[2], "new-key");
  await answerDialog(false);
  expect(saves()).toHaveLength(0);
  expect(container.querySelector<HTMLInputElement>('.provider-field input[type="password"]')?.value).toBe("dummy-key");
});

it("serializes successive changes using the acknowledged AI revision", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const inputs = await providerInputs(); await commit(inputs[0], "First label");
  expect(saves()).toHaveLength(1);
  await commit(inputs[0], "Second label");
  expect(saves()).toHaveLength(1);
  await act(async () => { finish({ ok: true, aiRevision: "acknowledged-first", aiConsent: { at: 1, target: aiTarget(config) } }); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(saves()).toHaveLength(2);
  expect(saves()[1].aiRevision).toBe("acknowledged-first");
  expect(saves()[1].settings.ai.providers[0].label).toBe("Second label");
  await mount({ ...saves()[0].settings.ai, updatedAt: "acknowledged-first" }, { aiConsent: { at: 1, target: aiTarget(config) } });
  expect(container.querySelector<HTMLInputElement>(".provider-field input")?.value).toBe("Second label");
});

it("restores saved config after a failed save and reports its reason", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  sendMessage.mockResolvedValueOnce({ ok: false, error: "保存先が利用できません。" });
  const inputs = await providerInputs(); await commit(inputs[0], "Changed label");
  expect(saves()).toHaveLength(1);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelector<HTMLInputElement>(".provider-field input")?.value).toBe(config.providers[0].label);
  expect(container.textContent).toContain("保存先が利用できません。");
  expect(onSaved).not.toHaveBeenCalled();
});

it("restores an invalid committed URL without saving or requesting permissions", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  const inputs = await providerInputs(); await commit(inputs[1], "http://external.example/v1");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelectorAll<HTMLInputElement>(".provider-field input")[1].value).toBe(MISTL_BASE_URL);
  expect(saves()).toHaveLength(0); expect(request).not.toHaveBeenCalled();
  expect(container.textContent).toContain("AI API の URL を確認してください。");
});

it("disables a provider immediately without transmission consent", async () => {
  const config = httpConfig(); await mount(config);
  await act(async () => { container.querySelector<HTMLButtonElement>('.provider-card button[role="switch"]')!.click(); });
  expect(document.querySelector("dialog.confirm-dialog")).toBeNull();
  expect(saves()).toHaveLength(1);
  expect(saves()[0].settings.ai.providers[0].enabled).toBe(false);
});

it("deletes a provider after mistai deletion confirmation without transmission consent", async () => {
  const config = httpConfig(); await mount(config);
  vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
  await providerInputs();
  await act(async () => { container.querySelector<HTMLButtonElement>(".provider-card .danger-button")!.click(); });
  expect(document.querySelector("dialog.confirm-dialog")).toBeNull();
  expect(saves()).toHaveLength(1);
  expect(saves()[0].settings.ai.providers).toEqual([]);
});

it("commits a URL on Enter once and cancels it back to the saved destination", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  const inputs = await providerInputs(); const url = inputs[1];
  await act(async () => { url.focus(); });
  for (const value of ["https://new", "https://new.example", "https://new.example/v1"]) await inputValue(url, value);
  expect(document.querySelector("dialog.confirm-dialog")).toBeNull();
  await act(async () => { url.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(document.querySelectorAll("dialog.confirm-dialog")).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
  await answerDialog(false);
  expect(saves()).toHaveLength(0);
  expect(container.querySelectorAll<HTMLInputElement>(".provider-field input")[1].value).toBe(MISTL_BASE_URL);
});

it("saves AddConnectionPopup only on submit while retaining its typed API key", async () => {
  await mount();
  await act(async () => { container.querySelector<HTMLButtonElement>(".connection-add-button")!.click(); });
  const popup = document.body.querySelector<HTMLDivElement>(".connection-popup")!;
  await inputValue(popup.querySelector<HTMLInputElement>(".connection-name")!, "Local connection");
  await inputValue(popup.querySelector<HTMLInputElement>(".connection-url")!, "http://localhost:1234/v1");
  const key = popup.querySelector<HTMLInputElement>(".connection-api-key")!;
  for (const value of ["k", "key", "key-value"]) await inputValue(key, value);
  expect(key.value).toBe("key-value");
  expect(saves()).toHaveLength(0);
  expect(document.querySelector("dialog.confirm-dialog")).toBeNull();
  await act(async () => { popup.querySelector<HTMLFormElement>("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0].settings.ai.providers[0]).toMatchObject({ label: "Local connection", baseUrl: "http://localhost:1234/v1", apiKey: "key-value" });
  expect(request).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
});

it("confirms HTTPS host access for a new connection before it has a selected model", async () => {
  await mount();
  contains.mockResolvedValue(false);
  await act(async () => { container.querySelector<HTMLButtonElement>(".connection-add-button")!.click(); });
  const popup = document.body.querySelector<HTMLDivElement>(".connection-popup")!;
  await inputValue(popup.querySelector<HTMLInputElement>(".connection-url")!, "https://new.example/v1");
  await act(async () => { popup.querySelector<HTMLFormElement>("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(document.querySelector("dialog.confirm-dialog")?.textContent).toContain("API への接続を許可しますか");
  expect(request).not.toHaveBeenCalled(); expect(saves()).toHaveLength(0);
  let clicking = false;
  request.mockImplementation(() => { expect(clicking).toBe(true); return Promise.resolve(true); });
  await act(async () => {
    clicking = true;
    document.querySelector<HTMLButtonElement>("dialog.confirm-dialog .confirm-actions button:last-child")!.click();
    clicking = false;
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(request).toHaveBeenCalledWith({ origins: ["https://new.example/*"] });
  expect(saves()).toHaveLength(1);
  expect(saves()[0].aiApprovals).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("throttles save notifications across consecutive successful changes", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  const inputs = await providerInputs();
  await commit(inputs[0], "First label");
  await commit(inputs[0], "Second label");
  expect(saves()).toHaveLength(2);
  expect(onSaved).toHaveBeenCalledTimes(1);
  now.mockReturnValue(13_000);
  await commit(inputs[0], "Third label");
  expect(saves()).toHaveLength(3);
  expect(onSaved).toHaveBeenCalledTimes(2);
});

it("places task-specific settings and the tagging toggle on the Tasks tab", async () => {
  await mount(roomConfig()); await click("タスク");
  for (const label of ["タグ付け", "ミックスの曲選び", "AI 作曲", "曲名の候補"]) expect(container.textContent).toContain(label);
  const toggle = container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="AI タグ付け"]')!;
  await act(async () => { toggle.click(); });
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { aiTaggingEnabled: false } });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("hides the sharing tab and offers no provider activation controls", async () => {
  await mount(roomConfig());
  expect([...container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).not.toContain("共有");
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("接続");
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
  await reasoning("high");
  expect(saves()[0].settings.ai.providers[0].models).toEqual(["dummy-model"]);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("offers music metadata in the composition selector and shows the metered label", async () => {
  const config = roomConfig();
  const peer = { peerId: "dummy-peer", models: ["dummy-music", "dummy-chat"],
    modelInfo: { "dummy-music": { kind: "music", metered: true }, "dummy-chat": { kind: "chat" } } };
  await mount(config, { status: { providers: [], rooms: { "dummy-room": { roomStatus: "online", providers: [peer] } } },
    aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク");
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="AI 作曲のモデル"]')!;
  expect(select.textContent).toContain("dummy-music · 従量課金");
  expect(select.textContent).not.toContain("dummy-chat");
  await act(async () => {
    select.value = JSON.stringify({ providerId: config.providers[0].id, model: "dummy-music" });
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await answerDialog(true);
  expect(saves()[0].settings.aiLocal.tasks.composition.ref).toEqual({ providerId: config.providers[0].id, model: "dummy-music" });
  expect(saves()[0].settings.ai.providers[0].modelInfo).toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps legacy HTTP composition models selectable while filtering advertised non-music kinds", async () => {
  const config = httpConfig();
  config.providers[0].models = ["custom-audio-model", "dummy-chat", "lyria-dummy"];
  config.providers[0].modelInfo = { "dummy-chat": { kind: "chat" } };
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク");
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="AI 作曲のモデル"]')!;
  expect(select.textContent).toContain("custom-audio-model");
  expect(select.textContent).toContain("lyria-dummy");
  expect(select.textContent).not.toContain("dummy-chat");
  await act(async () => {
    select.value = JSON.stringify({ providerId: config.providers[0].id, model: "custom-audio-model" });
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await answerDialog(true);
  expect(saves()[0].settings.aiLocal.tasks.composition.ref.model).toBe("custom-audio-model");
});

it("preserves the saved composition reference when discovery no longer lists its model", async () => {
  const config = roomConfig();
  const localSettings = emptyAiLocalSettings();
  localSettings.tasks.composition = { reasoningEffort: "none", ref: { model: "saved-music", providerId: config.providers[0].id } };
  await mount(config, { localSettings, aiConsent: { at: 1, target: aiTarget(config) } });
  await click("タスク");
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="AI 作曲のモデル"]')!;
  expect(select.selectedOptions[0].textContent).toContain("saved-music");
  expect(saves()).toHaveLength(0);
});

it("adds mistl locally without sending keys or contacting it", async () => {
  await mount(); await click("この端末の mistl を追加");
  expect(container.textContent).toContain("mistl (この端末)");
  expect(saves()).toHaveLength(1);
  expect(saves()[0].settings.ai.providers[0].baseUrl).toBe(MISTL_BASE_URL);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("detects mistl only after confirmation and sends no configured API key", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("この端末の mistl を検出", false);
  expect(sendMessage).not.toHaveBeenCalled();
  await click("この端末の mistl を検出");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "ai-probe-mistl", consent: true, aiRevision: config.updatedAt });
  expect(container.textContent).toContain("mistl を検出しました");
});

it("retains uncommitted provider text while its settings panel is hidden and storage refreshes", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  const inputs = await providerInputs(); await inputValue(inputs[0], "Uncommitted name");
  container.hidden = true;
  await mount(structuredClone(config), { aiConsent: { at: 1, target: aiTarget(config) } });
  container.hidden = false;
  expect(container.querySelector<HTMLInputElement>(".provider-field input")?.value).toBe("Uncommitted name");
  expect(saves()).toHaveLength(0);
});

it("keeps keys removable before onboarding without enabling or contacting AI", async () => {
  const config = httpConfig(); await mount(config, { consentPending: true });
  const remove = [...container.querySelectorAll("button")].find(element => element.textContent?.endsWith("の API キーを削除"))!;
  expect(remove.disabled).toBe(false);
  await act(async () => { remove.click(); });
  const saved = saves()[0];
  expect(saved.settings.ai.providers[0].apiKey).toBe("");
  expect(saved.aiRevision).toBe(config.updatedAt);
  expect(request).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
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
  await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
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

it("forces the catalog to refresh on each explicitly confirmed manual request", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  await click("モデル一覧を取得");
  await click("モデル一覧を取得");
  expect(sendMessage.mock.calls.filter(([message]) => message.type === "ai-models")).toHaveLength(2);
  expect(saves().length).toBeGreaterThanOrEqual(1);
  expect(saves()[0].settings.ai.providers[0].models).toEqual(["dummy-second"]);
});

it("preserves cached models when a confirmed HTTP model list is empty", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  sendMessage.mockImplementation(async message => message.type === "ai-models"
    ? { ok: true, models: [] }
    : { ok: true, aiRevision: "empty-catalog", aiConsent: undefined });
  await click("モデル一覧を取得");
  expect(saves()).toHaveLength(0);
  expect(container.textContent).toContain("LLM API の応答形式が不正です。");
});

it.each(["baseUrl", "apiKey"] as const)("discards a catalog result after the provider %s changes", async field => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await click("モデル一覧を取得");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  const next = structuredClone(config); next.updatedAt = "changed-connection";
  next.providers[0][field] = field === "baseUrl" ? "http://localhost:9999/v1" : "replacement-key";
  await mount(next);
  await act(async () => { finish({ ok: true, models: ["obsolete-model"] }); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(saves()).toHaveLength(0);
  expect(container.textContent).not.toContain("obsolete-model");
  expect(container.textContent).not.toContain("1 件のモデルを取得しました。");
});

it("deduplicates catalog models and preserves automatic saving", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  sendMessage.mockImplementation(async message => message.type === "ai-models"
    ? { ok: true, models: ["z-model", "a-model", "z-model"] }
    : { ok: true, aiRevision: "deduplicated-catalog", aiConsent: undefined });
  await click("モデル一覧を取得");
  expect(saves()).toHaveLength(1);
  expect(saves()[0].settings.ai.providers[0].models).toEqual(["a-model", "z-model"]);
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it("formats model RPC error codes while discarding remote error text", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  sendMessage.mockResolvedValueOnce({ ok: false, code: "UPSTREAM_REQUEST_FAILED", error: "private-key-and-prompt" });
  await click("モデル一覧を取得");
  expect(container.textContent).not.toContain("private-key-and-prompt");
  expect(container.textContent).toContain("LLM API へのリクエストに失敗しました。");
  expect(saves()).toHaveLength(0);
});

it("does not publish a catalog response after its AbortSignal times out", async () => {
  const config = httpConfig(); await mount(config, { aiConsent: { at: 1, target: aiTarget(config) } });
  let finish!: (reply: unknown) => void;
  sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await click("モデル一覧を取得");
  vi.useFakeTimers();
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(15_001); });
    await act(async () => { finish({ ok: true, models: ["late-model"] }); await Promise.resolve(); });
    expect(saves()).toHaveLength(0);
    expect(container.textContent).not.toContain("late-model");
  } finally { vi.useRealTimers(); }
});

it("sanitizes rejected model RPC promises and mistl probe failures", async () => {
  const config = httpConfig(); await mount(config);
  sendMessage.mockRejectedValueOnce(new Error("private-key-and-prompt"));
  await click("モデル一覧を取得");
  expect(container.textContent).not.toContain("private-key-and-prompt");
  expect(container.textContent).toContain("LLM API へのリクエストに失敗しました。");
  sendMessage.mockResolvedValueOnce({ ok: false, code: "UPSTREAM_BAD_RESPONSE", error: "private-probe-data" });
  await click("この端末の mistl を検出");
  expect(container.textContent).not.toContain("private-probe-data");
  expect(saves()).toHaveLength(0);
});

it("shows the runtime extension origin and copies the origin and replacement command", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const onCopied = vi.fn();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await mount(emptyLlmConfig(), { onCopied });
  const origin = `chrome-extension://${chrome.runtime.id}`;
  const command = `mistl config set ai.api_allowed_origins '${JSON.stringify(["https://tik-choco.github.io", "https://app.tik-choco.com", origin])}'`;
  expect(container.querySelector("#mistl-origin")?.textContent).toContain(origin);
  expect(container.querySelector("#mistl-origin")?.textContent).toContain(command);
  expect(container.textContent).toContain("mistl config get ai.api_allowed_origins");
  expect(container.textContent).toContain("set は全体を置き換えます");
  await click("オリジンをコピー");
  await click("コマンドをコピー");
  expect(writeText.mock.calls).toEqual([[origin], [command]]);
  expect(onCopied).toHaveBeenCalledTimes(2);
  expect(sendMessage).not.toHaveBeenCalled();
});

it.each(["モデル一覧を取得", "この端末の mistl を検出"])("shows safe origin permission guidance for %s", async action => {
  await mount(httpConfig());
  sendMessage.mockResolvedValueOnce({ ok: false, code: "MISTL_ORIGIN_NOT_ALLOWED", error: "private-response-body" });
  await click(action);
  expect(container.querySelector(".ai-status")?.textContent).toContain(`mistl の ai.api_allowed_origins に chrome-extension://${chrome.runtime.id} を追加してください`);
  expect(container.querySelector('.ai-status a[href="#settings/ai/mistl-origin"]')).not.toBeNull();
  expect(container.textContent).not.toContain("private-response-body");
  expect(saves()).toHaveLength(0);
});

it("keeps generic remote HTTP errors without the origin permission error link", async () => {
  await mount(httpConfig("https://dummy.example/v1"));
  sendMessage.mockResolvedValueOnce({ ok: false, code: "UPSTREAM_HTTP_ERROR", error: "private-response-body" });
  await click("モデル一覧を取得");
  expect(container.querySelector(".ai-status")?.textContent).toContain("LLM API");
  expect(container.querySelector('.ai-status a[href="#settings/ai/mistl-origin"]')).toBeNull();
  expect(container.textContent).not.toContain("private-response-body");
});

it("uses the Firefox location origin in the permission command", async () => {
  const origin = "moz-extension://7b51a79f-f027-4bea-85d0-64d17390a97a";
  vi.stubGlobal("location", { origin, hash: "" });
  await mount();
  expect(container.querySelector("#mistl-origin")?.textContent).toContain(origin);
  expect(container.querySelector("#mistl-origin")?.textContent).toContain(`mistl config set ai.api_allowed_origins '["https://tik-choco.github.io","https://app.tik-choco.com","${origin}"]'`);
  expect(container.querySelector("#mistl-origin")?.textContent).not.toContain(`chrome-extension://${chrome.runtime.id}`);
});

it("links a saved origin refusal status to the permission guidance", async () => {
  await mount(httpConfig(), { status: { providers: [], lastFailureAt: 1, error: "safe origin guidance", errorCode: "MISTL_ORIGIN_NOT_ALLOWED" } });
  expect(container.querySelector('.ai-status a[href="#settings/ai/mistl-origin"]')).not.toBeNull();
});

it("opens the connection guidance when its help link is followed from another tab", async () => {
  await mount(httpConfig(), { status: { providers: [], lastFailureAt: 1, error: "safe origin guidance", errorCode: "MISTL_ORIGIN_NOT_ALLOWED" } });
  await click("タスク");
  expect(container.querySelector("#mistl-origin")).toBeNull();
  await act(async () => {
    history.replaceState(null, "", "#settings/ai/mistl-origin");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(container.querySelector("#mistl-origin")).not.toBeNull();
  expect(document.activeElement?.id).toBe("mistl-origin");
  await act(async () => { button("タスク").click(); });
  expect(button("タスク").getAttribute("aria-selected")).toBe("true");
  expect(container.querySelector("#mistl-origin")).toBeNull();
  const link = container.querySelector<HTMLAnchorElement>('.ai-status a[href="#settings/ai/mistl-origin"]')!;
  await act(async () => { link.click(); });
  expect(document.activeElement?.id).toBe("mistl-origin");
  history.replaceState(null, "", location.pathname);
});
