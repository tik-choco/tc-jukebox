import { afterEach, expect, it, vi } from "vitest";
import { createOverlayTabs } from "../src/background/overlay-tabs";
import { readLocal } from "../src/shared/storage";

afterEach(() => vi.unstubAllGlobals());

it("keeps tab snapshots independent across worker restart and removes closed tab state", async () => {
  const session: Record<string, unknown> = {};
  vi.stubGlobal("chrome", { storage: { session: {
    get: async () => structuredClone(session),
    set: async (patch: object) => Object.assign(session, structuredClone(patch)),
  } } });
  const tabs = createOverlayTabs();
  await tabs.load();
  const initial = { x: 20, y: 30, minimized: false };
  await tabs.ensure(1, initial);
  await tabs.ensure(2, initial);
  await tabs.setUi(1, { x: 200, y: 300, minimized: true });
  await tabs.setHidden(1, true);
  expect(tabs.get(2)).toEqual({ hidden: false, overlayUi: initial });
  const restored = createOverlayTabs();
  await restored.load();
  expect(restored.get(1)).toEqual({ hidden: true, overlayUi: { x: 200, y: 300, minimized: true } });
  await restored.remove(1);
  expect(session.overlayTabs).toEqual({ "2": { hidden: false, overlayUi: initial } });
  await restored.ensure(1, initial);
  expect(restored.get(1).hidden).toBe(false);
});

it.each([false, true])("migrates legacy overlayUi while preserving an existing default (%s)", async existing => {
  const legacy = { x: 30, y: 40, minimized: true };
  const current = { x: 50, y: 60, minimized: false };
  const data: Record<string, unknown> = { overlayUi: legacy, ...(existing ? { overlayUiDefault: current } : {}) };
  vi.stubGlobal("chrome", { storage: { local: {
    get: async () => structuredClone(data),
    set: async (patch: object) => Object.assign(data, structuredClone(patch)),
    remove: async (keys: string[]) => { for (const key of keys) delete data[key]; },
  } } });
  expect((await readLocal()).overlayUiDefault).toEqual(existing ? current : legacy);
  expect(data.overlayUi).toEqual(legacy);
  expect((await readLocal({ migrateOverlayUi: true })).overlayUiDefault).toEqual(existing ? current : legacy);
  expect(data.overlayUiDefault).toEqual(existing ? current : legacy);
  expect(data).not.toHaveProperty("overlayUi");
});

it("moves a tab's state to its replacement tab (prerender) and keeps the user's choice over the new default", async () => {
  const session: Record<string, unknown> = {};
  vi.stubGlobal("chrome", { storage: { session: {
    get: async () => structuredClone(session),
    set: async (patch: object) => Object.assign(session, structuredClone(patch)),
  } } });
  const tabs = createOverlayTabs();
  await tabs.load();
  const initial = { x: 20, y: 30, minimized: false };
  await tabs.ensure(7, initial);
  await tabs.setUi(7, { x: 400, y: 120, minimized: true });
  await tabs.setHidden(7, true);
  await tabs.ensure(8, initial); // 置き換え先が先に接続して既定値で作られた場合
  await tabs.replace(7, 8);
  expect(tabs.get(8)).toEqual({ hidden: true, overlayUi: { x: 400, y: 120, minimized: true } });
  expect(session.overlayTabs).toEqual({ "8": { hidden: true, overlayUi: { x: 400, y: 120, minimized: true } } });
  await tabs.replace(99, 8); // 状態のないタブからの置き換えでは何も変えない
  expect(tabs.get(8).hidden).toBe(true);
});
