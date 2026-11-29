import { afterEach, expect, it, vi } from "vitest";
import { createRoomProvider, deleteProvider, emptyLlmConfig, patchProvider, setDefaultModel } from "@tik-choco/mistai/llm-config";
import {
  AI_ROOM_DEFAULT_MODEL, defaultAiSettings, emptyAiLocalSettings, migrateAiSettings,
  parseAiConfig, parseAiLocalSettings, resolveAiTarget,
} from "../src/shared/ai-config";
import { aiTarget, aiTargetRequiresApproval, hasAiConsent } from "../src/shared/ai-consent";
import { CONSENT_VERSION } from "../src/shared/consent";
import { readLocal } from "../src/shared/storage";
import { createVaultSnapshot } from "../src/shared/vault-data";
import { vaultLocal } from "./vault-fixtures";

const legacyHttp = { ...defaultAiSettings, mode: "http" as const,
  baseUrl: "https://dummy.example.invalid/v1", model: "dummy-model", apiKey: "dummy-key" };
const consent = { version: CONSENT_VERSION, decidedAt: 1, global: "off" as const, autoImport: false, allSites: false };

afterEach(() => vi.unstubAllGlobals());

it("preserves beta.3 model kind and metered metadata while normalizing unadvertised entries", () => {
  const ai = migrateAiSettings(legacyHttp);
  ai.providers[0].modelInfo = { "dummy-model": { kind: "music", metered: true }, hidden: { kind: "music" } };
  expect(parseAiConfig(ai).providers[0].modelInfo).toEqual({ "dummy-model": { kind: "music", metered: true } });
});

it("migrates disabled legacy settings to an empty shared config", () => {
  expect(migrateAiSettings({ ...legacyHttp, mode: "none" })).toEqual(emptyLlmConfig());
});

it("migrates HTTP credentials and model into a provider and default reference", () => {
  const ai = migrateAiSettings(legacyHttp);
  expect(ai.providers).toHaveLength(1);
  expect(ai.defaultModel).toEqual({ providerId: ai.providers[0].id, model: "dummy-model" });
  expect(resolveAiTarget({ ai })).toEqual(legacyHttp);
});

it.each(["dummy-room-model", ""])("migrates room selection preserving provider model choice %j", model => {
  const ai = migrateAiSettings({ ...defaultAiSettings, mode: "room", roomId: "dummy-room", model });
  expect(ai.providers[0].baseUrl).toBe("mist-network://dummy-room");
  expect(ai.providers[0].apiKey).toBe("");
  expect(ai.network.roomId).toBe("dummy-room");
  expect(ai.defaultModel?.model).toBe(model || AI_ROOM_DEFAULT_MODEL);
  expect(resolveAiTarget({ ai })).toEqual({ ...defaultAiSettings, mode: "room", roomId: "dummy-room", model });
});

it("persists transport migration once and preserves stable provider references on subsequent reads", async () => {
  const stored: Record<string, unknown> = { settings: { ai: legacyHttp } };
  const set = vi.fn(async (patch: Record<string, unknown>) => { Object.assign(stored, patch); });
  vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async () => structuredClone(stored)), set } } });
  const first = await readLocal({ migrateAi: true });
  const second = await readLocal({ migrateAi: true });
  expect(set).toHaveBeenCalledOnce();
  expect(second.settings.ai).toEqual(first.settings.ai);
  expect(second.settings.aiLocal).toEqual(emptyAiLocalSettings());
  expect(second.settings.ai).not.toHaveProperty("mode");
});

it("does not persist migration from page readers", async () => {
  const set = vi.fn();
  vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async () => ({ settings: { ai: legacyHttp } })), set } } });
  expect((await readLocal()).settings.ai.providers[0].apiKey).toBe("dummy-key");
  expect(set).not.toHaveBeenCalled();
});

it("resolves per-task references and efforts with mistai default fallback", () => {
  const ai = migrateAiSettings(legacyHttp);
  const room = createRoomProvider(ai, { roomId: "dummy-room" });
  const aiLocal = emptyAiLocalSettings();
  aiLocal.tasks.mix = { ref: { providerId: room.id, model: "dummy-room-model" }, reasoningEffort: "high" };
  aiLocal.tasks.name = { ref: { providerId: "dummy-missing-provider", model: "dummy-other" }, reasoningEffort: "low" };
  expect(resolveAiTarget({ ai, aiLocal }, "mix")).toMatchObject({ mode: "room", roomId: "dummy-room", model: "dummy-room-model", reasoningEffort: "high" });
  expect(resolveAiTarget({ ai, aiLocal }, "name")).toMatchObject({ mode: "http", model: "dummy-model", reasoningEffort: "low" });
  expect(resolveAiTarget({ ai, aiLocal }, "tagging")).toEqual(legacyHttp);
  patchProvider(ai, ai.defaultModel!.providerId, { enabled: false });
  expect(resolveAiTarget({ ai, aiLocal }, "name")).toBeUndefined();
});

it("requires consent for each task destination while keeping an exact migrated approval", () => {
  const ai = migrateAiSettings(legacyHttp);
  const room = createRoomProvider(ai, { roomId: "dummy-room" });
  const aiLocal = emptyAiLocalSettings();
  aiLocal.tasks.mix = { ref: { providerId: room.id, model: "dummy-room-model" }, reasoningEffort: "none" };
  const data = { settings: { ai, aiLocal }, consent, aiConsent: { at: 1, target: aiTarget(legacyHttp), targets: [] as string[] } };
  expect(hasAiConsent(data, "tagging")).toBe(true);
  expect(hasAiConsent(data, "mix")).toBe(false);
  data.aiConsent.targets.push(aiTarget(resolveAiTarget(data.settings, "mix")!));
  expect(hasAiConsent(data, "mix")).toBe(true);
  expect(hasAiConsent({ ...data, consent: undefined }, "mix")).toBe(false);
  aiLocal.tasks.mix.ref!.model = "dummy-changed-model";
  expect(hasAiConsent(data, "mix")).toBe(false);
});

it("requires approval for a changed key while permitting immediate key deletion", () => {
  const target = resolveAiTarget({ ai: migrateAiSettings(legacyHttp) })!;
  expect(aiTargetRequiresApproval(target, { ...target, apiKey: "dummy-other-key" })).toBe(true);
  expect(aiTargetRequiresApproval(target, { ...target, apiKey: "" })).toBe(false);
});

it("does not resurrect deleted room providers or defaults when parsing retained legacy metadata", () => {
  const ai = migrateAiSettings({ ...defaultAiSettings, mode: "room", roomId: "dummy-room" });
  const providerId = ai.providers[0].id;
  ai.presets = [{ id: "dummy-preset", label: "Dummy", providerId, model: "dummy-model" }];
  ai.defaultPresetId = "dummy-preset";
  deleteProvider(ai, providerId);
  setDefaultModel(ai, undefined);
  const parsed = parseAiConfig(ai);
  expect(parsed.providers).toEqual([]);
  expect(parsed.defaultModel).toBeUndefined();
});

it("validates and whitelists config and local settings without enabling provider hosting", () => {
  const ai = migrateAiSettings(legacyHttp);
  expect(parseAiConfig({ ...ai, unknown: "dummy-secret" })).not.toHaveProperty("unknown");
  expect(() => parseAiConfig({ ...ai, providers: [{ ...ai.providers[0], baseUrl: "http://dummy.example.invalid/v1" }] })).toThrow();
  expect(() => parseAiConfig({ ...ai, defaultModel: { providerId: "dummy-provider", model: "dummy\nmodel" } })).toThrow();
  expect(() => parseAiLocalSettings({ tasks: { tagging: { reasoningEffort: "dummy-invalid" } } })).toThrow();
  expect(parseAiLocalSettings({ tasks: {}, roomProvide: { "dummy-room": { enabled: true } }, recentModels: [] }).roomProvide).toEqual({});
});

it("keeps shared config, task refs, credentials and AI approvals outside vault snapshots", () => {
  const data = vaultLocal();
  data.settings.ai = migrateAiSettings(legacyHttp);
  data.settings.aiLocal = emptyAiLocalSettings();
  data.settings.aiLocal.tasks.mix = { ref: { providerId: "dummy-private-provider", model: "dummy-private-model" }, reasoningEffort: "high" };
  data.aiConsent = { at: 1, target: aiTarget(legacyHttp) };
  const snapshot = createVaultSnapshot(data);
  expect(snapshot.settings).not.toHaveProperty("ai");
  expect(snapshot.settings).not.toHaveProperty("aiLocal");
  expect(JSON.stringify(snapshot)).not.toContain("dummy-key");
  expect(JSON.stringify(snapshot)).not.toContain("dummy-private-provider");
  expect(snapshot).not.toHaveProperty("aiConsent");
});
