// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NetworkDiagnosticsPanel } from "../src/dashboard/network-diagnostics";
import type { NetworkDiagnosticsResult } from "../src/shared/network-diagnostics";

let container: HTMLDivElement;
let snapshot: NetworkDiagnosticsResult;
let storageChanged: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
const sendMessage = vi.fn();
const writeText = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  snapshot = { enabled: true, network: "error", entries: [
    { time: 1, source: "background", kind: "http", level: "error", details: { event: "<img src=x>", status: 503 } },
    { time: 2, source: "offscreen", kind: "p2p", level: "info", details: { event: "join" } },
  ] };
  sendMessage.mockReset().mockImplementation(async (message: { action: string; enabled?: boolean }) => {
    if (message.action === "configure") snapshot = { ...snapshot, enabled: message.enabled === true, entries: [] };
    if (message.action === "clear") snapshot = { ...snapshot, entries: [] };
    return structuredClone(snapshot);
  });
  writeText.mockReset().mockResolvedValue(undefined);
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
  vi.stubGlobal("chrome", {
    runtime: { sendMessage, getManifest: () => ({ version: "0.1.0" }) },
    storage: { onChanged: {
      addListener: (listener: typeof storageChanged) => { storageChanged = listener; }, removeListener: vi.fn(),
    } },
  });
});

afterEach(() => { render(null, container); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount(showDeveloperInfo = true) {
  await act(async () => { render(h(NetworkDiagnosticsPanel, { showDeveloperInfo }), container); });
}

async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(item => item.textContent === label);
  if (!button) throw new Error(`Missing button ${label}`);
  await act(async () => { button.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
}

it("hides network diagnostics and performs no request outside developer mode", async () => {
  await mount(false);
  expect(container.textContent).toBe("");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("shows sanitized details as text and filters by kind and severity", async () => {
  await mount();
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("<img src=x>");
  const [kind, level] = container.querySelectorAll("select");
  await act(async () => { kind.value = "http"; kind.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  await act(async () => { level.value = "info"; level.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(0);
});

it("configures recording on this device and clears the displayed copy on disable", async () => {
  await mount();
  await act(async () => { container.querySelector<HTMLInputElement>('input[role="switch"]')!.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "network-diagnostics", action: "configure", enabled: false });
  expect(container.querySelector("table")).toBeNull();
  expect(container.textContent).not.toContain("<img src=x>");
  await act(async () => { container.querySelector<HTMLInputElement>('input[role="switch"]')!.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "network-diagnostics", action: "configure", enabled: true });
});

it("follows a local recording switch change", async () => {
  await mount();
  snapshot = { ...snapshot, enabled: false, entries: [] };
  await act(async () => { storageChanged({ networkDiagnosticsEnabled: { newValue: false } }, "local"); });
  expect(container.querySelector("table")).toBeNull();
  expect(container.querySelector<HTMLInputElement>('input[role="switch"]')!.checked).toBe(false);
});

it("copies the full JSON export with metadata and clears both sources through background", async () => {
  await mount();
  expect(container.textContent).toContain("トークン・API キー");
  await click("コピー");
  const exported = JSON.parse(writeText.mock.calls[0][0]);
  expect(exported).toMatchObject({ extensionVersion: "0.1.0", protocolVersion: 4, network: "error" });
  expect(exported.entries).toHaveLength(2);
  await click("消去");
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "network-diagnostics", action: "clear" });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(0);
});

it("saves a JSON Blob through a download link", async () => {
  const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:dummy-diagnostics");
  const clickLink = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe("tc-jukebox-network-log.json");
    expect(this.href).toBe("blob:dummy-diagnostics");
  });
  await mount();
  await click("ファイルに保存");
  expect(clickLink).toHaveBeenCalledOnce();
  const blob = createObjectURL.mock.calls[0][0] as Blob;
  expect(blob.type).toBe("application/json");
  expect(JSON.parse(await blob.text())).toMatchObject({ protocolVersion: 4, extensionVersion: "0.1.0" });
});
