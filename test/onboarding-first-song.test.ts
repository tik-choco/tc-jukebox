// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import en from "../public/_locales/en/messages.json";
import ja from "../public/_locales/ja/messages.json";
import zhCN from "../public/_locales/zh_CN/messages.json";
import type { DashboardRequest } from "../src/shared/messages";
import type { LocalData } from "../src/shared/storage";

it.each([
  {
    global: "off", language: "ja", messages: ja, heading: "最初の曲を追加して再生",
    instructions: "ライブラリの URL 欄に YouTube の曲の URL を貼り付けて「曲を追加」を押します。追加した曲の「再生」を押すと聴けます。",
  },
  {
    global: "receive", language: "en", messages: en, heading: "Add and play your first song",
    instructions: "Paste a YouTube song URL into the library’s URL field and select Add track. Then select Play next to the song.",
  },
  {
    global: "share", language: "zh_CN", messages: zhCN, heading: "添加并播放第一首歌",
    instructions: "将 YouTube 歌曲链接粘贴到音乐库的链接输入框中，点击「添加歌曲」，再点击歌曲旁的「播放」。",
  },
] as const)("guides a first launch in $language with GLOBAL $global", async ({ global, language, messages, heading, instructions }) => {
  vi.resetModules();
  const { act } = await import("preact/test-utils");
  const { render } = await import("preact");
  const container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  history.replaceState(null, "", "/dashboard.html#welcome");

  const data: Partial<LocalData> = {};
  const listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();
  const notifyStorageChanged = () => listeners.forEach(listener => listener({}, "local"));
  const youtubeId = "dQw4w9WgXcQ";
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  const track = { id: `yt:${youtubeId}`, youtubeId, title: "First song", artist: "Test artist", tags: [] };
  const sendMessage = vi.fn(async (request: DashboardRequest) => {
    switch (request.type) {
      case "consent-update":
        data.consent = { version: 1, decidedAt: Date.now(), global: request.global, autoImport: request.autoImport, allSites: false };
        notifyStorageChanged();
        return { ok: true };
      case "library-add":
        data.library = [{ track, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: Date.now() }];
        notifyStorageChanged();
        return { ok: true };
      case "play":
        return { ok: true };
    }
  });

  vi.stubGlobal("chrome", {
    i18n: {
      getUILanguage: () => language,
      getMessage: (key: keyof typeof messages) => messages[key]?.message ?? "",
    },
    runtime: { sendMessage },
    storage: {
      local: { get: async () => structuredClone(data) },
      onChanged: {
        addListener: listeners.add.bind(listeners),
        removeListener: listeners.delete.bind(listeners),
      },
    },
  });

  const submit = async (selector: string) => {
    await act(async () => { container.querySelector<HTMLButtonElement>(selector)!.click(); });
    await act(async () => { await Promise.resolve(); });
  };

  try {
    await act(async () => { await import("../src/dashboard/main"); });
    expect(container.textContent).not.toContain(heading);
    await act(async () => {
      container.querySelector<HTMLInputElement>(`.consent-panel input[value="${global}"]`)!.click();
    });
    if (global === "share") {
      await act(async () => {
        container.querySelectorAll<HTMLInputElement>('input[name="library-share"]')[1].click();
      });
    }
    await submit('.consent-panel button[type="submit"]');
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "consent-update", global }));

    const walkthrough = [...container.querySelectorAll("h2")].find(node => node.textContent === heading)?.parentElement;
    expect(walkthrough?.querySelector("p")?.textContent).toBe(instructions);
    const action = walkthrough!.querySelector("button")!;
    expect(action.textContent).toBe(messages.homeAddUrl.message);
    expect([...walkthrough!.querySelectorAll("button")].map(button => button.textContent)).toContain(messages.homeTurnOnAutoImport.message);
    expect(walkthrough!.textContent).toContain(messages.homeAutoImportDescription.message);
    await act(async () => { action.click(); });
    const input = container.querySelector<HTMLInputElement>('.add-form input[type="url"]')!;
    expect(input).toBe(document.activeElement);
    await act(async () => {
      input.value = url;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit('.add-form button[type="submit"]');
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "library-add", url }));

    const trackList = container.querySelector(".track-list")!;
    expect(trackList.textContent).toContain(track.title);
    const play = [...trackList.querySelectorAll("button")].find(node => node.textContent === messages.dashboardPlay.message);
    expect(play).toBeDefined();
    await act(async () => { play!.click(); });
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "play", source: "library", trackId: track.id }));
  } finally {
    render(null, container);
    container.remove();
    vi.unstubAllGlobals();
  }
});
