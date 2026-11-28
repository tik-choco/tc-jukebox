// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GlobalAiCatalogView } from "../src/shared/global-ai";
import { defaultSettings } from "../src/shared/storage";

let receive: (message: GlobalAiCatalogView) => void;
let disconnect: () => void;
let container: HTMLDivElement;
let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
const connect = vi.fn();
const portDisconnect = vi.fn();
const get = vi.fn();
const sendMessage = vi.fn();
const offer = { peer: "dummy-peer", gid: `g:${"a".repeat(22)}`, title: "近くの試聴曲", mime: "audio/wav" as const, bytes: 12 };

beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  container = document.createElement("div"); container.id = "app"; document.body.append(container);
  location.href = "http://localhost/dashboard.html";
  get.mockReset().mockResolvedValue({ settings: defaultSettings, consent: { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false } });
  sendMessage.mockReset().mockResolvedValue({ ok: true });
  portDisconnect.mockReset();
  connect.mockReset().mockImplementation(({ name }: { name: string }) => name === "popup" ? {
    onMessage: { addListener: vi.fn() }, onDisconnect: { addListener: vi.fn() }, disconnect: vi.fn(),
  } : {
    onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
    onDisconnect: { addListener: (listener: typeof disconnect) => { disconnect = listener; } }, disconnect: portDisconnect,
  });
  vi.stubGlobal("chrome", {
    runtime: { id: "dummy-extension", connect, sendMessage },
    identity: { getRedirectURL: () => "https://dummy.example.test/spotify" },
    storage: { local: { get }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});
afterEach(() => { render(null, container); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount() {
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => { [...container.querySelectorAll<HTMLButtonElement>("nav button")].find(node => node.textContent === "AI で作曲")!.click(); });
}

it("drops a disconnected catalog and receives the new snapshot after reconnecting", async () => {
  await mount();
  expect(connect).toHaveBeenCalledWith({ name: "global-ai-catalog" });
  expect(container.querySelector(".global-ai-song")).toBeNull();
  await act(async () => receive({ type: "global-ai-catalog", songs: [offer] }));
  expect(container.querySelector(".global-ai-song h3")!.textContent).toBe(offer.title);
  vi.useFakeTimers();
  try {
    await act(async () => disconnect());
    expect(container.querySelector(".global-ai-song")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(connect.mock.calls.filter(([options]) => options.name === "global-ai-catalog")).toHaveLength(2);
    await act(async () => receive({ type: "global-ai-catalog", songs: [offer] }));
    expect(container.querySelector(".global-ai-song h3")!.textContent).toBe(offer.title);
  } finally { vi.useRealTimers(); }
});

it("reflects peer departure or session hiding from a new catalog snapshot", async () => {
  await mount();
  await act(async () => receive({ type: "global-ai-catalog", songs: [offer] }));
  await act(async () => receive({ type: "global-ai-catalog", songs: [] }));
  expect(container.querySelector(".global-ai-song")).toBeNull();
  render(null, container);
  expect(portDisconnect).toHaveBeenCalledOnce();
});
