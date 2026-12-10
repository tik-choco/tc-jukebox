import { afterEach, describe, expect, it, vi } from "vitest";
import { createProvider, emptyLlmConfig, patchProvider, setDefaultModel } from "@tik-choco/mistai/llm-config";
import { createAiQueue } from "../src/background/ai-queue";
import { aiTarget } from "../src/shared/ai-consent";
import { emptyAiLocalSettings, resolveAiTarget } from "../src/shared/ai-config";
import type { AiEnrichment } from "../src/shared/ai-config";
import { CONSENT_VERSION } from "../src/shared/consent";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import type { LibraryEntry } from "../src/core/types";

afterEach(() => vi.unstubAllGlobals());

function fixture(distinctName = true, approveName = true) {
  const ai = emptyLlmConfig();
  const tagging = createProvider(ai, "Dummy tags");
  patchProvider(ai, tagging, { baseUrl: "https://tags.example.invalid/v1", apiKey: "dummy-key", models: ["dummy-tags"] });
  setDefaultModel(ai, { providerId: tagging, model: "dummy-tags" });
  const names = createProvider(ai, "Dummy names");
  patchProvider(ai, names, { baseUrl: "https://names.example.invalid/v1", apiKey: "dummy-name-key", models: ["dummy-names"] });
  const aiLocal = emptyAiLocalSettings();
  aiLocal.tasks.name = { reasoningEffort: "high", ref: distinctName ? { providerId: names, model: "dummy-names" } : undefined };
  aiLocal.tasks.tagging = { reasoningEffort: "high" };
  aiLocal.tasks.mix = { reasoningEffort: "low", ref: { providerId: names, model: "dummy-names" } };
  const entry: LibraryEntry = { track: { id: "dummy-song", title: "Dummy song", artist: "Dummy artist", tags: [] },
    liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 1, metaCheckedAt: 1, aiTitleFallback: true };
  const settings = { ...defaultSettings, ai, aiLocal };
  const tagTarget = aiTarget(resolveAiTarget(settings, "tagging")!);
  const nameTarget = aiTarget(resolveAiTarget(settings, "name")!);
  const data = { settings, library: [entry], consent: { version: CONSENT_VERSION, decidedAt: 1,
    global: "off", autoImport: false, allSites: false }, aiConsent: { at: 1, target: tagTarget,
    targets: approveName ? [tagTarget, nameTarget] : [tagTarget] } } as LocalData;
  const apply = vi.fn(async (current: LibraryEntry, result: AiEnrichment) => {
    if ("checkedAt" in result) { current.aiCheckedAt = result.checkedAt; current.track.tags = result.tags; }
    if ("nameProposal" in result) current.aiNameCheckedAt = 1;
  });
  const queue = createAiQueue({ run: async task => task(), getData: () => data, getGeneration: () => 0,
    save: async patch => { Object.assign(data, patch); }, metadataAllowed: () => true,
    findCurrent: source => data.library.find(item => item.track.id === source.track.id), apply, getMetadataDeps: vi.fn() });
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: JSON.stringify({ tracks: [{ i: 0, tags: ["rock"] }] }) } }] }));
  vi.stubGlobal("fetch", fetchImpl);
  vi.stubGlobal("chrome", { permissions: { contains: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage: vi.fn() } });
  return { data, queue, fetchImpl, apply };
}

describe("AI task routing", () => {
  it("separates name proposals and tags across approved targets and preserves each effort", async () => {
    const { data, queue, fetchImpl, apply } = fixture();
    queue.schedule();
    await vi.waitFor(() => expect(data.library[0].aiCheckedAt).toBeDefined());
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0][0]).toBe("https://names.example.invalid/v1/chat/completions");
    expect(fetchImpl.mock.calls[1][0]).toBe("https://tags.example.invalid/v1/chat/completions");
    const nameBody = JSON.parse(fetchImpl.mock.calls[0][1]!.body as string);
    const tagsBody = JSON.parse(fetchImpl.mock.calls[1][1]!.body as string);
    expect(nameBody.model).toBe("dummy-names");
    expect(nameBody.reasoning_effort).toBe("high");
    expect(JSON.parse(nameBody.messages[1].content).tracks).toEqual([{ i: 0, artist: "Dummy artist", title: "Dummy song" }]);
    expect(tagsBody.model).toBe("dummy-tags");
    expect(JSON.parse(tagsBody.messages[1].content).tracks[0].resolveTitle).toBe(false);
    expect(apply.mock.calls[0][1]).toEqual({ nameProposal: null });
    expect(apply.mock.calls[1][1]).toEqual({ checkedAt: expect.any(Number), tags: ["rock"] });
  });

  it("keeps a single combined request for matching targets and effort", async () => {
    const { data, queue, fetchImpl } = fixture(false);
    queue.schedule();
    await vi.waitFor(() => expect(data.library[0].aiCheckedAt).toBeDefined());
    expect(fetchImpl).toHaveBeenCalledOnce();
    const body = JSON.parse(fetchImpl.mock.calls[0][1]!.body as string);
    expect(JSON.parse(body.messages[1].content).tracks[0].resolveTitle).toBe(true);
  });

  it("omits title requests when only the tagging target has consent", async () => {
    const { data, queue, fetchImpl } = fixture(true, false);
    queue.schedule();
    await vi.waitFor(() => expect(data.library[0].aiCheckedAt).toBeDefined());
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0][0]).toBe("https://tags.example.invalid/v1/chat/completions");
    const body = JSON.parse(fetchImpl.mock.calls[0][1]!.body as string);
    expect(JSON.parse(body.messages[1].content).tracks[0].resolveTitle).toBe(false);
    expect(data.library[0].aiNameCheckedAt).toBeUndefined();
  });

  it("resolves the mix task override and reasoning effort", async () => {
    const { queue, fetchImpl } = fixture();
    const reply = await queue.requestMix([{ role: "user", content: "Dummy candidates" }], content => content, () => true);
    expect(reply).toBeDefined();
    expect(fetchImpl.mock.calls[0][0]).toBe("https://names.example.invalid/v1/chat/completions");
    const body = JSON.parse(fetchImpl.mock.calls[0][1]!.body as string);
    expect(body.model).toBe("dummy-names");
    expect(body.reasoning_effort).toBe("low");
  });

  it("resolves names independently when the tagging target lacks consent", async () => {
    const { data, queue, fetchImpl, apply } = fixture();
    const nameTarget = aiTarget(resolveAiTarget(data.settings, "name")!);
    data.aiConsent = { at: 1, target: nameTarget, targets: [nameTarget] };
    queue.schedule();
    await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce());
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0][0]).toBe("https://names.example.invalid/v1/chat/completions");
    expect(data.library[0].aiNameCheckedAt).toBeDefined();
    expect(data.library[0].aiCheckedAt).toBeUndefined();
    expect(data.library[0].track.tags).toEqual([]);
  });

  it("reserves separate name and tagging requests against the shared hourly limit", async () => {
    const { data, queue, fetchImpl, apply } = fixture();
    data.aiRequestTimes = Array.from({ length: 59 }, () => Date.now());
    queue.schedule();
    await vi.waitFor(() => expect(data.aiStatus?.error).toBe("errAiHourlyLimit"));
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledOnce();
    expect(data.aiRequestTimes).toHaveLength(60);
    expect(data.library[0].aiCheckedAt).toBeUndefined();
  });

  it("rechecks the task target after permission resolution", async () => {
    const { data, queue, fetchImpl } = fixture();
    vi.mocked(chrome.permissions.contains).mockImplementation(async () => {
      data.settings.aiLocal.tasks.mix = { reasoningEffort: "low" };
      return true;
    });
    expect(await queue.requestMix([{ role: "user", content: "Dummy candidates" }], content => content, () => true)).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
