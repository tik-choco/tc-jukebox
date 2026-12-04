// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import en from "../public/_locales/en/messages.json";
import ja from "../public/_locales/ja/messages.json";
import zhCN from "../public/_locales/zh_CN/messages.json";
import type { DashboardRequest } from "../src/shared/messages";
import type { LocalData } from "../src/shared/storage";

const languages = [
  {
    global: "off", language: "ja", messages: ja, heading: "最初の曲を追加して再生",
    instructions: "ライブラリの URL 欄に YouTube の曲の URL を貼り付けて「追加して再生」を押します。", addAndPlay: "追加して再生",
    videoLinkHelp: "再生したい YouTube 動画を開き、「共有」からその動画のリンクをコピーして、ここに貼り付けてください。",
  },
  {
    global: "receive", language: "en", messages: en, heading: "Add and play your first song",
    instructions: "Paste a YouTube song URL into the library’s URL field and select Add and Play.", addAndPlay: "Add and Play",
    videoLinkHelp: "Open the YouTube video you want to play, choose Share, and copy the video link. Paste it here.",
  },
  {
    global: "share", language: "zh_CN", messages: zhCN, heading: "添加并播放第一首歌",
    instructions: "将 YouTube 歌曲链接粘贴到音乐库的链接输入框中，点击「添加并播放」。", addAndPlay: "添加并播放",
    videoLinkHelp: "打开想播放的 YouTube 视频，点击「分享」，复制该视频的链接并粘贴到这里。",
  },
] as const;

it.each([
  ...languages.map(locale => ({ ...locale, mode: "play" })),
  { ...languages[0], mode: "add" },
  { ...languages[0], mode: "failure" },
])("guides a first launch in $language with GLOBAL $global ($mode)", async ({ global, language, messages, heading, instructions, addAndPlay, videoLinkHelp, mode }) => {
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
  let finishSave!: () => void;
  const saveGate = new Promise<void>(resolve => { finishSave = resolve; });
  const libraryAtPlayback: string[][] = [];
  const sendMessage = vi.fn(async (request: DashboardRequest) => {
    switch (request.type) {
      case "consent-update":
        data.consent = { version: 1, decidedAt: Date.now(), global: request.global, autoImport: request.autoImport, allSites: false };
        notifyStorageChanged();
        return { ok: true };
      case "library-add":
        await saveGate;
        if (mode === "failure") return { ok: false, libraryAddError: "save" };
        (data.library ??= []).push({ track, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: Date.now() });
        notifyStorageChanged();
        return { ok: true };
      case "play":
        libraryAtPlayback.push(data.library?.map(entry => entry.track.id) ?? []);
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
    const enterUrl = async (value: string) => {
      await act(async () => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const playButton = [...container.querySelectorAll<HTMLButtonElement>(".add-form button")]
      .find(button => button.textContent === addAndPlay);
    if (mode === "play") {
      for (const unusableUrl of [
        "https://www.youtube.com/@artist",
        "https://www.youtube.com/results?search_query=song",
      ]) {
        await enterUrl(unusableUrl);
        expect(container.querySelector("#library-add-error")?.textContent).toBe(videoLinkHelp);
        expect(input.getAttribute("aria-describedby")).toBe("library-add-error");
        expect(input.value).toBe(unusableUrl);
        expect(input.disabled).toBe(false);
        expect(input.readOnly).toBe(false);
        expect(input).toBe(document.activeElement);
        expect(playButton?.disabled).toBe(true);
      }
    }
    await enterUrl(url);
    expect(container.querySelector("#library-add-error")).toBeNull();
    expect(playButton?.disabled).toBe(false);
    if (mode === "add") await submit('.add-form button[type="submit"]');
    else await act(async () => { playButton!.click(); });

    const requests = () => sendMessage.mock.calls.map(([request]) => request)
      .filter(request => request.type === "library-add" || request.type === "play");
    const addRequest = expect.objectContaining({ type: "library-add", url });
    expect(requests()).toEqual([addRequest]);
    expect(data.library).toBeUndefined();

    await act(async () => { finishSave(); });
    await act(async () => {});
    expect(requests()).toEqual(mode === "play"
      ? [addRequest, expect.objectContaining({ type: "play", source: "library", trackId: track.id })]
      : [addRequest]);
    expect(libraryAtPlayback).toEqual(mode === "play" ? [[track.id]] : []);
    expect(data.library?.map(entry => entry.track) ?? []).toEqual(mode === "failure" ? [] : [track]);
    if (mode === "failure") {
      expect(container.querySelector("#library-add-error")?.textContent).toBe(messages.libraryAdd_save.message);
    } else {
      expect(container.querySelector(".track-list")?.textContent).toContain(track.title);
    }
  } finally {
    render(null, container);
    container.remove();
    vi.unstubAllGlobals();
  }
});
