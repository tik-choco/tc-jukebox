// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import { emptyFriendState } from "../src/shared/friends";

let container: HTMLDivElement;
let data: Partial<LocalData>;
let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
const sendMessage = vi.fn();
const track = { id: "dummy-track", title: "ダミー曲", artist: "ダミーアーティスト", tags: [] };

beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  location.href = "http://localhost/dashboard.html";
  container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  const friendState = emptyFriendState();
  friendState.friends = [
    { did: "dummy-friend-a", name: "フレンド甲", addedAt: 1, online: false },
    { did: "dummy-friend-b", name: "フレンド乙", addedAt: 1, online: true },
  ];
  data = { consent: { version: 1, decidedAt: 1, global: "share", autoImport: true, allSites: false }, settings: defaultSettings, friendState, mixes: [], mixTracks: {} };
  sendMessage.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", {
    runtime: { id: "dummy-extension", sendMessage: (message: { type: string }) => message.type === "popup-state"
      ? Promise.resolve({ ok: true, state: {} }) : sendMessage(message) },
    identity: { getRedirectURL: () => "https://dummy.example.test/spotify" },
    storage: { local: { get: async () => structuredClone(data) }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});

afterEach(() => {
  render(null, container);
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(node => node.textContent === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}

async function click(text: string): Promise<void> {
  await act(async () => { button(text).click(); });
}

async function mount(): Promise<void> {
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => { await Promise.resolve(); });
  await click("ミックス");
}

function savedMix(): void {
  data.mixes = [{ id: "dummy-mix", name: "保存済みミックス", description: "みんなの選曲", members: ["self", "dummy-friend-a"], trackKeys: ["dummy-key"], createdAt: 1, ai: false }];
  data.mixTracks = { "dummy-mix": { count: 20, tracks: { "dummy-key": track } } };
}

it("creates a mix with self and multiple selected friends at a supported size", async () => {
  await mount();
  await click("新しいミックス");
  expect(button("作成").disabled).toBe(true);
  const boxes = [...container.querySelectorAll<HTMLInputElement>('.mix-form input[type="checkbox"]')];
  expect(boxes[0].checked).toBe(true);
  expect(boxes[0].disabled).toBe(true);
  await act(async () => { boxes[1].click(); boxes[2].click(); });
  const select = container.querySelector<HTMLSelectElement>(".mix-form select")!;
  expect([...select.options].map(option => option.value)).toEqual(["20", "30", "50"]);
  await act(async () => { select.value = "50"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("作成");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "mix-create", members: ["self", "dummy-friend-a", "dummy-friend-b"], count: 50 });
  expect(container.querySelector(".mix-form")).toBeNull();
});

it("keeps the creation form open and shows a failed background request", async () => {
  sendMessage.mockResolvedValue({ ok: false, error: "共有曲を取得してください。" });
  await mount();
  await click("新しいミックス");
  await act(async () => { container.querySelectorAll<HTMLInputElement>('.mix-form input[type="checkbox"]')[1].click(); });
  await click("作成");
  expect(container.querySelector(".mix-form")).not.toBeNull();
  expect(container.textContent).toContain("共有曲を取得してください。");
});

it("shows saved tracks and sends play, rename, remake and deletion commands", async () => {
  savedMix();
  await mount();
  expect(container.querySelector(".mix-card h2")?.textContent).toBe("保存済みミックス");
  expect(container.querySelector(".mix-tracks")?.textContent).toContain("ダミー曲 — ダミーアーティスト");
  await click("このミックスを再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "play", playbackTarget: "tab", source: "mix:dummy-mix" });
  await click("名前変更");
  const name = container.querySelector<HTMLInputElement>(".mix-rename input")!;
  expect(name.maxLength).toBe(40);
  await act(async () => { name.value = "新しい名前"; name.dispatchEvent(new Event("input", { bubbles: true })); });
  await click("保存");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "mix-rename", id: "dummy-mix", name: "新しい名前" });
  await click("作り直し");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "mix-remake", id: "dummy-mix" });
  vi.useFakeTimers();
  await click("削除");
  expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "mix-delete" }));
  expect(button("元に戻す")).toBeDefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "mix-delete", id: "dummy-mix" });
});

it("shows the removed-member notice while retaining saved tracks and playback", async () => {
  savedMix();
  data.friendState!.friends = [];
  await mount();
  expect(container.querySelector(".mix-removed")?.textContent).toBe("解除されたメンバーを含む");
  expect(container.querySelector(".mix-tracks")?.textContent).toContain("ダミー曲");
  expect(button("このミックスを再生").disabled).toBe(false);
  expect(button("作り直し").disabled).toBe(true);
  await click("新しいミックス");
  expect(button("作成").disabled).toBe(true);
});

it("restores the original mix when deletion is undone", async () => {
  savedMix();
  await mount();
  await click("削除");
  expect(container.querySelector(".mix-card")).toBeNull();
  await click("元に戻す");
  expect(container.querySelector(".mix-card h2")?.textContent).toBe("保存済みミックス");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("saves a staged deletion once when the dashboard unmounts before the deadline", async () => {
  savedMix();
  await mount();
  vi.useFakeTimers();
  await click("削除");
  await act(async () => { render(null, container); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "mix-delete", id: "dummy-mix" });
  await vi.advanceTimersByTimeAsync(8000);
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it("restores the row and reports an error if committing the deletion fails", async () => {
  savedMix();
  await mount();
  vi.useFakeTimers();
  sendMessage.mockResolvedValue({ ok: false, error: "削除できませんでした。再試行してください。" });
  await click("削除");
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(container.querySelector(".mix-card h2")?.textContent).toBe("保存済みミックス");
  expect(container.textContent).toContain("削除できませんでした。再試行してください。");
});
