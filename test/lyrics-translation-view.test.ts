// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLyricsView } from "../src/shared/lyrics-view";
import { createLyrics } from "../src/shared/lyrics-controller";
import { confirmDialog } from "../src/shared/confirm-dialog";
import type { PlayerView } from "../src/shared/messages";
import type { LyricsTranslationState } from "../src/shared/lyrics-types";

vi.mock("../src/shared/lyrics-consent", () => ({ confirmLyricsUse: vi.fn(async () => true) }));
vi.mock("../src/shared/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));

const sample = "[00:01.00]Dummy first\n[00:03.50][00:06.25]Dummy second";
const trackId = "yt:dummy000001";
const player: PlayerView = { current: { track: { id: trackId, title: "Dummy", artist: "Example", tags: [] }, liked: false, likedBy: 0 }, playing: true, position: 4, duration: 60, volume: 50, muted: false, queueIndex: 0, queueLength: 1, network: "offline", nearbyPeers: 0, onlinePeers: 0, needsGesture: false, overlayEnabled: true };
const translated = [{ t: "最初", r: "さいしょ" }, { t: "二番目" }, { t: "二番目" }];
const confirm = { mode: "http", destination: "https://ai.example.invalid/v1", model: "dummy-model", apiKey: false,
  consentTarget: "dummy-target", aiRevision: "dummy-revision", lines: 2, characters: 23 };
let translation: LyricsTranslationState;
let stored: Record<string, unknown>;
const ports: { name: string; disconnect: ReturnType<typeof vi.fn> }[] = [];
const send = vi.fn(async (request: { type: string; requestId?: string }): Promise<unknown> => {
  switch (request.type) {
    case "lyrics-state": return { enabled: true };
    case "lyrics-get": return { status: "ready", lyrics: { syncedLyrics: sample } };
    case "lyrics-translation-state": return translation;
    case "lyrics-translation-start": return { ok: true, requestId: request.requestId, trackId, key: "dummy-key", count: 3, lines: translated };
    default: return { ok: true };
  }
});

beforeEach(() => {
  translation = { available: true, trackId, key: "dummy-key", count: 3, confirm } as LyricsTranslationState;
  stored = {};
  ports.length = 0;
  send.mockClear();
  vi.mocked(confirmDialog).mockClear();
  vi.stubGlobal("chrome", {
    runtime: { sendMessage: send, connect: vi.fn(({ name }: { name: string }) => { const port = { name, disconnect: vi.fn() }; ports.push(port); return port; }) },
    storage: {
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      local: { get: vi.fn(async () => stored), set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(stored, items); }) },
    },
    permissions: { onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

const buttons = (element: HTMLElement) => [...element.querySelectorAll<HTMLButtonElement>(".lyrics-translation button")].filter(button => !button.hidden);

it("puts readings and translations inside the right synced rows without adding siblings", () => {
  const view = createLyricsView(vi.fn());
  view.show({ syncedLyrics: sample });
  view.update(4);
  expect(view.translate(translated)).toBe(true);
  const rows = view.element.querySelectorAll<HTMLElement>(".lyrics-content > *");
  expect(rows).toHaveLength(3);
  expect(rows[0].querySelector(".lyric-original")?.textContent).toBe("Dummy first");
  expect(rows[0].querySelector(".lyric-reading")?.textContent).toBe("さいしょ");
  expect(rows[0].querySelector(".lyric-translation")?.textContent).toBe("最初");
  expect(rows[1].querySelector(".lyric-reading")).toBeNull();
  expect(rows[1].querySelector(".lyric-translation")?.textContent).toBe("二番目");
  expect(rows[1].getAttribute("aria-current")).toBe("true");
  view.update(7);
  expect(rows[1].hasAttribute("aria-current")).toBe(false);
  expect(view.element.querySelectorAll(".lyrics-content > *")[2].getAttribute("aria-current")).toBe("true");
  // A result for another number of lines is refused.
  expect(view.translate([{ t: "x" }])).toBe(false);
  view.destroy();
});

it("rebuilds plain lyrics into one row per line only when a translation exists", () => {
  const view = createLyricsView(vi.fn());
  view.show({ plainLyrics: "<b>Dummy plain</b>\n\nDummy second" });
  expect(view.lineCount()).toBe(3);
  expect(view.translate([{ t: "平文" }, {}, { t: "二行目", r: "にぎょうめ" }])).toBe(true);
  const rows = view.element.querySelectorAll<HTMLElement>(".lyrics-content > .lyrics-plain-line");
  expect(rows).toHaveLength(3);
  expect(rows[0].querySelector(".lyric-original")?.textContent).toBe("<b>Dummy plain</b>");
  expect(view.element.querySelector("b")).toBeNull();
  expect(rows[1].textContent).toBe("");
  expect(rows[2].querySelector(".lyric-reading")?.textContent).toBe("にぎょうめ");
  view.translate(undefined);
  expect(view.element.querySelector(".lyrics-plain")?.textContent).toBe("<b>Dummy plain</b>\n\nDummy second");
  view.destroy();
});

it("shows no button when the feature is unavailable", async () => {
  translation = { available: false };
  const control = createLyrics(vi.fn());
  control.update(player);
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ target: "background", type: "lyrics-translation-state" }));
  await Promise.resolve();
  expect(control.element.querySelector<HTMLElement>(".lyrics-translation")!.hidden).toBe(true);
  expect(buttons(control.element)).toHaveLength(0);
  control.destroy();
});

it("shows a cached result as toggles without a review, and remembers the toggles", async () => {
  translation = { available: true, trackId, key: "dummy-key", count: 3, lines: translated };
  const control = createLyrics(vi.fn());
  control.update(player);
  await vi.waitFor(() => expect(control.element.querySelector(".lyric-translation")).toBeTruthy());
  expect(confirmDialog).not.toHaveBeenCalled();
  expect(send.mock.calls.map(call => call[0].type)).not.toContain("lyrics-translation-start");
  const [showTranslation, showReading] = buttons(control.element);
  expect(buttons(control.element).map(button => button.textContent)).toEqual(["訳", "読み"]);
  expect(showTranslation.getAttribute("aria-pressed")).toBe("true");
  showTranslation.click();
  expect(showTranslation.getAttribute("aria-pressed")).toBe("false");
  expect(control.element.querySelector(".lyrics-view")!.classList.contains("lyrics-hide-translation")).toBe(true);
  expect(showReading.getAttribute("aria-pressed")).toBe("true");
  expect(stored).toEqual({ lyricsTranslationView: { translation: false, reading: true } });
  control.destroy();
});

it("sends only after the review, holds a port while running and shows the result", async () => {
  const control = createLyrics(vi.fn());
  document.body.append(control.element);
  control.update(player);
  await vi.waitFor(() => expect(buttons(control.element).map(button => button.textContent)).toEqual(["訳と読み"]));
  expect(send.mock.calls.map(call => call[0].type)).not.toContain("lyrics-translation-start");
  buttons(control.element)[0].click();
  await vi.waitFor(() => expect(control.element.querySelector(".lyric-translation")).toBeTruthy());
  expect(confirmDialog).toHaveBeenCalledOnce();
  const review = JSON.stringify(vi.mocked(confirmDialog).mock.calls[0][0]);
  expect(review).toContain("https://ai.example.invalid/v1");
  expect(review).toContain("dummy-model");
  expect(review).toContain("曲名・アーティスト・再生位置");
  const started = send.mock.calls.find(call => call[0].type === "lyrics-translation-start")![0];
  expect(started).toMatchObject({ key: "dummy-key", consentTarget: "dummy-target", aiRevision: "dummy-revision" });
  expect(ports).toEqual([expect.objectContaining({ name: `lyrics-translation:${started.requestId}` })]);
  expect(ports[0].disconnect).toHaveBeenCalled();
  expect(buttons(control.element).map(button => button.textContent)).toEqual(["訳", "読み"]);
  control.destroy();
});

it("sends nothing when the review is declined, and offers a retry after a failure", async () => {
  vi.mocked(confirmDialog).mockResolvedValueOnce(false);
  const control = createLyrics(vi.fn());
  control.update(player);
  await vi.waitFor(() => expect(buttons(control.element)).toHaveLength(1));
  buttons(control.element)[0].click();
  await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledOnce());
  await new Promise(resolve => setTimeout(resolve));
  expect(send.mock.calls.map(call => call[0].type)).not.toContain("lyrics-translation-start");
  const failing = send.getMockImplementation()!;
  send.mockImplementation(async request => request.type === "lyrics-translation-start"
    ? { ok: false, errorCode: "errLyricsTranslationTimedOut", error: "dummy" } : failing(request));
  buttons(control.element)[0].click();
  await vi.waitFor(() => expect(buttons(control.element).map(button => button.textContent)).toEqual(["再試行"]));
  expect(control.element.querySelector(".lyrics-translation-status")?.textContent).toBe("AI の応答が時間内に届きませんでした。");
  const starts = () => send.mock.calls.filter(call => call[0].type === "lyrics-translation-start").length;
  expect(starts()).toBe(1);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(starts()).toBe(1);
  send.mockImplementation(failing);
  control.destroy();
});

it("disables the setting until AI is ready and links to the AI settings", async () => {
  const { h, render } = await import("preact");
  const { LyricsTranslationSettings } = await import("../src/dashboard/lyrics-settings");
  const { createProvider, emptyLlmConfig, patchProvider, setDefaultModel } = await import("@tik-choco/mistai/llm-config");
  const { aiTarget } = await import("../src/shared/ai-consent");
  const { emptyAiLocalSettings, resolveAiTarget } = await import("../src/shared/ai-config");
  const { defaultSettings } = await import("../src/shared/storage");
  const root = document.createElement("div");
  document.body.append(root);
  const send = vi.fn(async () => true);
  const onAiSettings = vi.fn();
  const consent = { version: 1, decidedAt: 1, global: "off" as const, autoImport: false, allSites: false };
  render(h(LyricsTranslationSettings, { data: { settings: defaultSettings, consent }, pending: false, send, onAiSettings }), root);
  const toggle = root.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(toggle.disabled).toBe(true);
  expect(toggle.checked).toBe(false);
  root.querySelector<HTMLButtonElement>("button")!.click();
  expect(onAiSettings).toHaveBeenCalledOnce();
  const ai = emptyLlmConfig();
  const provider = createProvider(ai, "Dummy");
  patchProvider(ai, provider, { baseUrl: "https://ai.example.invalid/v1", models: ["dummy-model"] });
  setDefaultModel(ai, { providerId: provider, model: "dummy-model" });
  const settings = { ...defaultSettings, ai, aiLocal: emptyAiLocalSettings() };
  const { CONSENT_VERSION } = await import("../src/shared/consent");
  render(h(LyricsTranslationSettings, { data: { settings, consent: { ...consent, version: CONSENT_VERSION },
    aiConsent: { at: 1, target: aiTarget(resolveAiTarget(settings, "lyrics")!) } }, pending: false, send, onAiSettings }), root);
  expect(toggle.disabled).toBe(false);
  expect(root.querySelector("button")).toBeNull();
  toggle.click();
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { lyricsTranslationEnabled: true } });
  render(null, root);
});

it("does not show a finished result when the feature was turned off meanwhile", async () => {
  const control = createLyrics(vi.fn());
  control.update(player);
  await vi.waitFor(() => expect(buttons(control.element)).toHaveLength(1));
  const base = send.getMockImplementation()!;
  send.mockImplementation(async request => {
    if (request.type === "lyrics-translation-start") { translation = { available: false }; }
    return base(request);
  });
  buttons(control.element)[0].click();
  await vi.waitFor(() => expect(send.mock.calls.filter(call => call[0].type === "lyrics-translation-state")).toHaveLength(3));
  await new Promise(resolve => setTimeout(resolve));
  expect(control.element.querySelector(".lyric-translation")).toBeNull();
  expect(control.element.querySelector<HTMLElement>(".lyrics-translation")!.hidden).toBe(true);
  send.mockImplementation(base);
  control.destroy();
});

it("lets a switch left on be turned off after AI stopped being usable", async () => {
  const { h, render } = await import("preact");
  const { LyricsTranslationSettings } = await import("../src/dashboard/lyrics-settings");
  const { defaultSettings } = await import("../src/shared/storage");
  const root = document.createElement("div");
  document.body.append(root);
  const send = vi.fn(async () => true);
  render(h(LyricsTranslationSettings, { data: { settings: { ...defaultSettings, lyricsTranslationEnabled: true } },
    pending: false, send, onAiSettings: vi.fn() }), root);
  const toggle = root.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
  toggle.click();
  expect(send).toHaveBeenCalledWith({ type: "settings-update", settings: { lyricsTranslationEnabled: false } });
  render(null, root);
});
