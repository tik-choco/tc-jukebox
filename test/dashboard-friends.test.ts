// @vitest-environment happy-dom
import { answerDialog } from "./confirm-fixture";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import { defaultSettings } from "../src/shared/storage";
import { emptyFriendState, friendInviteDisplayKey, friendInviteInputKey } from "../src/shared/friends";
import type { FriendReply } from "../src/shared/friends";
import type { LocalData } from "../src/shared/storage";
import ja from "../public/_locales/ja/messages.json";
import en from "../public/_locales/en/messages.json";
import zh from "../public/_locales/zh_CN/messages.json";

let container: HTMLDivElement;
let data: Partial<LocalData>;
let did: string;
let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
const sendMessage = vi.fn();
const submittedLinks: { type: string; link: string | null; inputId: string }[] = [];
const track = { id: "yt:dummyvideo1", youtubeId: "dummyvideo1", title: "ダミー曲", artist: "ダミー", tags: [] };

beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  did = (await createDidIdentity()).did;
  location.href = "http://localhost/dashboard.html";
  container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  data = { consent: { version: 1, decidedAt: 1, global: "share", autoImport: true, allSites: false }, settings: defaultSettings, friendState: emptyFriendState() };
  submittedLinks.length = 0;
  sendMessage.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", {
    i18n: { getMessage: vi.fn(), getUILanguage: () => "ja" },
    runtime: { id: "dummy-extension", sendMessage: (message: { type: string }) => message.type === "popup-state"
      ? Promise.resolve({ ok: true, state: {} }) : sendMessage(message) },
    identity: { getRedirectURL: () => "https://dummy-extension.example.test/spotify" },
    storage: { local: { get: async () => structuredClone(data) }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
});

afterEach(() => {
  render(null, container);
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(): Promise<void> {
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => { await Promise.resolve(); });
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(node => node.textContent === text);
  if (!found) throw new Error(`Button missing ${text}`);
  return found;
}

async function click(text: string): Promise<void> { await act(async () => { button(text).click(); }); }

const locales = [
  { locale: "ja", catalog: ja },
  { locale: "en-US", catalog: en },
  { locale: "zh_CN", catalog: zh },
];

it.each([
  { ...locales[0], titles: ["Z", "阿", "中"] },
  { ...locales[1], titles: ["Z", "中", "阿"] },
  { ...locales[2], titles: ["阿", "中", "Z"] },
])("sorts equally ranked Friends tracks by title in $locale", async ({ locale, catalog, titles }) => {
  vi.spyOn(chrome.i18n, "getUILanguage").mockReturnValue(locale);
  data.friendState!.friends = [{ did, name: "Listener", addedAt: 1, online: false }];
  data.friendState!.libraries[did] = { rev: 1, receivedAt: 1, tracks: [
    { track: { ...track, id: "yt:dummyvideo2", title: "A" }, liked: false, plays: 20 },
    { track: { ...track, id: "yt:dummyvideo3", title: "中" }, liked: true, plays: 1 },
    { track: { ...track, id: "yt:dummyvideo4", title: "Z" }, liked: true, plays: 1 },
    { track: { ...track, id: "yt:dummyvideo5", title: "阿" }, liked: true, plays: 1 },
    { track: { ...track, id: "yt:dummyvideo6", title: "龘" }, liked: true, plays: 2 },
  ] };

  await mount();
  await click(catalog.dashboardFriends.message);
  expect([...container.querySelectorAll(".friend-library h2")].map(item => item.textContent)).toEqual(["龘", ...titles, "A"]);
});

it.each(locales)("renders Friends setup, empty, and retry states in $locale", async ({ locale, catalog }) => {
  vi.spyOn(chrome.i18n, "getUILanguage").mockReturnValue(locale);
  delete data.consent;
  data.friendStatus = "error";
  await mount();
  await click(catalog.dashboardFriends.message);

  const panel = container.querySelector(".friends-page")!;
  const setupHelp = panel.querySelector("#friend-limit")!;
  const create = button(catalog.friendsCreateInvite.message);
  const preview = button(catalog.friendsPreviewInvite.message);
  expect(create.disabled).toBe(true);
  expect(create.getAttribute("aria-describedby")).toBe(setupHelp.id);
  expect(preview.getAttribute("aria-describedby")).toBe(setupHelp.id);
  expect(setupHelp.textContent).toBe(catalog.friendsSetupHelp.message.replace("$1", catalog.onboardingWelcome.message));
  expect(setupHelp.querySelector("a")?.textContent).toBe(catalog.onboardingWelcome.message);
  expect(panel.querySelector(".empty")?.textContent).toBe(catalog.friendsEmpty.message);
  expect(panel.querySelector("#friend-link-help")?.textContent).toBe(catalog.friendsPasteHelp.message);
  expect(panel.querySelector('[role="alert"]')?.textContent).toBe(catalog.friendsRetrying.message);

  const inviteSection = create.closest("section")!;
  expect(panel.querySelector(`#${inviteSection.getAttribute("aria-labelledby")}`)?.textContent).toBe(catalog.friendsInviteHeading.message);
  expect(panel.querySelector("input")?.labels?.[0]?.textContent).toBe(catalog.friendsPasteInvite.message);
});

it.each(locales)("renders invitation action failures and an empty playlist in $locale", async ({ locale, catalog }) => {
  vi.spyOn(chrome.i18n, "getUILanguage").mockReturnValue(locale);
  data.friendState!.friends = [{ did, name: "Listener", addedAt: 1, online: false }];
  data.friendState!.libraries[did] = { rev: 1, receivedAt: 1, tracks: [] };
  sendMessage.mockImplementation(async message => message.type === "friend-create-invite"
    ? { ok: true, inviteId: "missing-invite" }
    : { ok: false, error: catalog.friendsInvalidInvite.message });
  await mount();
  await click(catalog.dashboardFriends.message);
  expect(container.querySelector('[aria-labelledby="friend-library-heading"] .empty')?.textContent).toBe(catalog.friendsPlaylistEmpty.message);

  await click(catalog.friendsCreateInvite.message);
  expect(container.querySelector('.friends-page [role="status"]')?.textContent).toBe(catalog.friendsInviteReadError.message);
  const input = container.querySelector<HTMLInputElement>(".friend-paste-form input")!;
  await act(async () => {
    input.value = "invalid-invite";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(container.querySelector(".status-error")?.textContent).toBe(catalog.friendsInvalidInvite.message);
});

it("confirms the public name and shortened DID before submitting a pasted invitation", async () => {
  sendMessage.mockImplementation(async message => {
    if (message.inputId) submittedLinks.push({ type: message.type, link: localStorage.getItem(friendInviteInputKey(message.inputId)), inputId: message.inputId });
    return message.type === "friend-preview-invite"
      ? { ok: true, invite: { did, name: "ダミーフレンド", exp: Date.now() + 1_000 } }
      : { ok: true };
  });
  await mount();
  await click("フレンド");
  const input = container.querySelector<HTMLInputElement>('input[placeholder="tcjb://friend/v1/…"]')!;
  await act(async () => {
    input.value = "tcjb://friend/v1/dummy";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "friend-preview-invite", inputId: expect.any(String) });
  expect(submittedLinks[0].link).toBe("tcjb://friend/v1/dummy");
  expect(container.textContent).toContain("ダミーフレンド");
  expect(container.textContent).toContain(`${did.slice(0, 18)}…${did.slice(-8)}`);
  expect(container.textContent).not.toContain(did);
  expect(sendMessage.mock.calls.some(([message]) => message.type === "friend-request")).toBe(false);
  await click("この人にフレンド申請");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "friend-request", inputId: expect.any(String) });
  expect(submittedLinks[1].link).toBe("tcjb://friend/v1/dummy");
  for (const entry of submittedLinks) expect(localStorage.getItem(friendInviteInputKey(entry.inputId))).toBeNull();
  expect(JSON.stringify(sendMessage.mock.calls)).not.toContain("tcjb://friend/v1/dummy");
});

it("reads the created invitation from the origin display bridge and clears that bridge", async () => {
  localStorage.setItem(friendInviteDisplayKey("dummy-invite"), "tcjb://friend/v1/dummy");
  sendMessage.mockResolvedValue({ ok: true, inviteId: "dummy-invite" });
  await mount();
  await click("フレンド");
  await click("招待リンクを作成");
  expect(container.querySelector<HTMLInputElement>("input[readonly]")?.value).toBe("tcjb://friend/v1/dummy");
  expect(localStorage.getItem(friendInviteDisplayKey("dummy-invite"))).toBeNull();
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "friend-create-invite" });
});

it("discards an old preview after editing and requests only the newly confirmed invitation", async () => {
  let finishPreview!: (reply: FriendReply) => void;
  sendMessage.mockImplementation(message => {
    const submittedLink = message.inputId ? localStorage.getItem(friendInviteInputKey(message.inputId)) : null;
    if (message.inputId) submittedLinks.push({ type: message.type, link: submittedLink, inputId: message.inputId });
    if (message.type === "friend-preview-invite" && submittedLink === "tcjb://friend/v1/dummy-old") {
      return new Promise<FriendReply>(resolve => { finishPreview = resolve; });
    }
    return Promise.resolve(message.type === "friend-preview-invite"
      ? { ok: true, invite: { did, name: "新しいダミーフレンド", exp: Date.now() + 1_000 } }
      : { ok: true });
  });
  await mount();
  await click("フレンド");
  const input = container.querySelector<HTMLInputElement>('input[placeholder="tcjb://friend/v1/…"]')!;
  const edit = async (value: string) => act(async () => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = async () => act(async () => {
    input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
  await edit("tcjb://friend/v1/dummy-old");
  await submit();
  await edit("tcjb://friend/v1/dummy-new");
  await act(async () => {
    finishPreview({ ok: true, invite: { did, name: "古いダミーフレンド", exp: Date.now() + 1_000 } });
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(container.querySelector(".friend-confirm")).toBeNull();
  expect(container.textContent).not.toContain("古いダミーフレンド");
  await submit();
  expect(container.querySelector(".friend-confirm h2")?.textContent).toBe("新しいダミーフレンド");
  await click("この人にフレンド申請");
  expect(submittedLinks.filter(entry => entry.type === "friend-request").map(entry => entry.link)).toEqual(["tcjb://friend/v1/dummy-new"]);
  expect(JSON.stringify(sendMessage.mock.calls)).not.toContain("tcjb://friend/v1/");
});

it("keeps the displayed new invitation when a different invitation is revoked", async () => {
  data.friendState!.invites = [
    { id: "dummy-old", name: "古い招待", createdAt: 1, exp: Date.now() + 1_000 },
    { id: "dummy-new", name: "新しい招待", createdAt: 2, exp: Date.now() + 1_000 },
  ];
  localStorage.setItem(friendInviteDisplayKey("dummy-new"), "tcjb://friend/v1/dummy-new");
  sendMessage.mockImplementation(async message => message.type === "friend-create-invite"
    ? { ok: true, inviteId: "dummy-new" } : { ok: true });
  await mount();
  await click("フレンド");
  await click("招待リンクを作成");
  await click("無効にする");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "friend-revoke-invite", id: "dummy-old" });
  expect(container.querySelector<HTMLInputElement>("input[readonly]")?.value).toBe("tcjb://friend/v1/dummy-new");
  const revokeNew = [...container.querySelectorAll<HTMLLIElement>(".friend-records li")].find(item => item.textContent?.includes("新しい招待"))!.querySelector("button")!;
  await act(async () => { revokeNew.click(); await Promise.resolve(); await Promise.resolve(); });
  expect(container.querySelector("input[readonly]")).toBeNull();
});

it("includes friends and invitation links in the clear-data explanation and confirmation", async () => {
  await mount();
  await click("設定");
  await click("詳細");
  expect(container.querySelector(".danger-zone")?.textContent).toContain("フレンド、招待リンク");
  await click("すべてのデータを消去");
  expect(document.querySelector("dialog")?.textContent).toContain("フレンド・招待リンク");
  await answerDialog(false);
  expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "clear-data" }));
});

it("shows cached offline playlists with liked tracks first and provides add and play actions", async () => {
  data.friendState!.friends = [{ did, name: "ダミーフレンド", addedAt: 1, online: false }];
  data.friendState!.libraries[did] = { rev: 1, receivedAt: 1, tracks: [
    { track: { ...track, id: "yt:dummyvideo2", title: "未いいね" }, liked: false, plays: 20 },
    { track, liked: true, plays: 1 },
  ] };
  await mount();
  await click("フレンド");
  expect(container.textContent).toContain("オフライン ・ 2 曲");
  expect(container.textContent).toContain("オフライン中は最後に取得した内容");
  expect([...container.querySelectorAll(".friend-library h2")].map(item => item.textContent)).toEqual(["ダミー曲", "未いいね"]);
  await click("ライブラリに追加");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "library-add", track, liked: false });
  await act(async () => {
    const play = [...container.querySelectorAll<HTMLButtonElement>(".friend-library button")].find(button => button.textContent === "再生")!;
    play.click();
  });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "friend-play", playbackTarget: "panel", did, trackId: track.id });
});

it("lets each local track be hidden from friends independently of anonymous sharing", async () => {
  data.library = [{ track, liked: true, disliked: false, shared: true, plays: 0, skips: 0, addedAt: 1 }];
  await mount();
  await click("ライブラリ");
  const checkbox = container.querySelector<HTMLInputElement>(".friend-visibility input")!;
  await act(async () => { checkbox.click(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "library-update", trackId: track.id, patch: { friendHidden: true } });
});

it("keeps library data intact while undo is available and restores the row across navigation", async () => {
  data.library = [{ track, liked: true, disliked: false, shared: true, plays: 4, skips: 2, addedAt: 1 }];
  await mount();
  await click("ライブラリ");
  vi.useFakeTimers();
  await click("削除");
  expect(container.querySelector(".track-row")).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled();
  await click("おすすめ");
  await click("元に戻す");
  await click("ライブラリ");
  expect(container.querySelector(".track-row h2")?.textContent).toBe(track.title);
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(sendMessage).not.toHaveBeenCalled();
  expect(data.library[0].plays).toBe(4);
});

it("commits library deletion only when the undo window expires", async () => {
  data.library = [{ track, liked: true, disliked: false, shared: true, plays: 4, skips: 2, addedAt: 1 }];
  await mount();
  await click("ライブラリ");
  vi.useFakeTimers();
  await click("削除");
  expect(button("元に戻す")).toBeDefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "library-remove", trackId: track.id });
  expect([...container.querySelectorAll("button")].some(node => node.textContent === "元に戻す")).toBe(false);
});

it("keeps a friend when removal is cancelled", async () => {
  data.friendState!.friends = [{ did: "dummy-friend", name: "ダミーフレンド", addedAt: 1, online: false }];
  await mount();
  await click("フレンド");
  await click("削除");
  expect(document.querySelector("dialog .danger")?.textContent).toBe("削除する");
  expect(sendMessage).not.toHaveBeenCalled();
  await answerDialog(false);
  expect(sendMessage).not.toHaveBeenCalled();
});
