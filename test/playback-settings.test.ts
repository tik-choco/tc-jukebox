import { afterEach, expect, it, vi } from "vitest";
import { defaultSettings, readLocal } from "../src/shared/storage";

afterEach(() => vi.unstubAllGlobals());

it("defaults playback to the side panel", async () => {
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({}) } } });
  expect(defaultSettings.playbackTarget).toBe("panel");
  expect((await readLocal()).settings.playbackTarget).toBe("panel");
});

it.each(["tab", "panel"] as const)("normalizes a saved %s playback target", async playbackTarget => {
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ settings: { playbackTarget } }) } } });
  expect((await readLocal()).settings.playbackTarget).toBe("panel");
});

it("discards saved page playback consent while preserving unrelated settings", async () => {
  const settings = { inPagePlayback: "on", openPlayerInForeground: true, volume: 35, muted: true, shareByDefault: false };
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ settings }) } } });
  const migrated = (await readLocal()).settings;
  expect(migrated).toMatchObject({ playbackTarget: "panel", volume: 35, muted: true, shareByDefault: false });
  expect(migrated).not.toHaveProperty("inPagePlayback");
  expect(migrated).not.toHaveProperty("openPlayerInForeground");
});

it("rejects an unknown saved playback target", async () => {
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ settings: { playbackTarget: "unknown" } }) } } });
  expect((await readLocal()).settings.playbackTarget).toBe("panel");
});

it("persists removal of legacy playback settings during background migration", async () => {
  const set = vi.fn(async (_patch: { settings: typeof defaultSettings }) => undefined);
  vi.stubGlobal("chrome", { storage: { local: {
    get: async () => ({ settings: { inPagePlayback: "on", openPlayerInForeground: true, playbackTarget: "tab" } }), set,
  } } });
  await readLocal({ migratePlaybackTarget: true });
  expect(set).toHaveBeenCalledOnce();
  const settings = set.mock.calls[0][0].settings;
  expect(settings.playbackTarget).toBe("panel");
  expect(settings).not.toHaveProperty("inPagePlayback");
  expect(settings).not.toHaveProperty("openPlayerInForeground");
});

