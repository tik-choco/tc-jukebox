// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from "vitest";
import { popupFixture } from "./popup-fixture";

let popup: Awaited<ReturnType<typeof popupFixture>>;
beforeEach(async () => { popup = await popupFixture(); });
afterEach(() => popup.cleanup());

it("queries the active tab without broad tabs access and subscribes to its state", async () => {
  await popup.mount();
  expect(popup.query).toHaveBeenCalledWith({ active: true, currentWindow: true });
  expect(popup.postMessage).toHaveBeenCalledWith({ type: "popup-watch", tabId: 5 });
  expect(popup.container.textContent).toContain("music.example.test");
});

it("labels ephemeral GLOBAL playback and limits actions to preview controls", async () => {
  popup.data.state.preview = { title: "<img src=x>", playing: false, loading: false, position: 0, duration: 5 };
  await popup.mount();
  expect(popup.container.querySelector(".title")?.textContent).toBe("<img src=x>");
  expect(popup.container.textContent).toContain("近くの人の AI 曲 (試聴)");
  expect(popup.container.querySelector('section img')).toBeNull();
  const toggle = popup.container.querySelector('.playback-button--primary');
  expect(toggle?.getAttribute("aria-label")).toBe("再生");
  expect(toggle?.getAttribute("aria-pressed")).toBe("false");
  expect(popup.container.querySelector('[aria-label="いいね"]')).toBeNull();
  expect(popup.container.textContent).not.toContain("プレイリストに追加");
  await popup.click("再生");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "toggle" });
});

it("starts the recommended mix and opens reused dashboard routes", async () => {
  await popup.mount();
  await popup.click("おすすめミックスを再生");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "start-playback", playbackTarget: "tab", windowId: 2 });
  await popup.click("ダッシュボードを開く");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "open-dashboard" });
  await popup.click("ダッシュボードの設定を開く");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "open-dashboard", settings: true });
});

it("shows preparation immediately, keeps it after the response, and restores controls on gesture request", async () => {
  await popup.mount();
  let finish!: (value: { ok: boolean }) => void;
  popup.sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const mix = [...popup.container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "おすすめミックスを再生")!;
  await popup.act(async () => { mix.click(); });
  expect(mix.disabled).toBe(true);
  expect(popup.container.textContent).toContain("YouTube を準備しています…");
  popup.data.state.preparing = true;
  popup.data.state.current = { track: { id: "yt:dummyVid001", title: "曲", artist: "歌手", tags: [] }, liked: false, likedBy: 0 };
  await popup.act(async () => { finish({ ok: true }); });
  await popup.flush();
  expect(popup.container.querySelector<HTMLButtonElement>(".playback-button--primary")?.disabled).toBe(true);
  expect(popup.container.textContent).toContain("YouTube を準備しています…");
  popup.data.state.preparing = false;
  popup.data.state.needsGesture = true;
  await popup.notify();
  expect(popup.container.textContent).not.toContain("YouTube を準備しています…");
  expect(popup.container.querySelector<HTMLButtonElement>(".playback-button--primary")?.disabled).toBe(false);
});

it("opens the privacy settings tab from the disabled recommendation explanation", async () => {
  popup.data.state.recommendationsEnabled = false;
  await popup.mount();
  expect(popup.container.querySelector('a[href="dashboard.html#settings/privacy"]')?.textContent).toBe("プライバシー");
  await popup.click("プライバシー");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "open-dashboard", settings: "privacy" });
});

it("uses the visible verified cover for lighting and removes it when entering preview", async () => {
  const artwork = "https://i.ytimg.com/vi/dummyVid001/default.jpg";
  popup.data.state.current = { track: { id: "yt:dummyVid001", title: "曲", artist: "歌手", artwork, tags: [] }, liked: false, likedBy: 0 };
  await popup.mount();
  expect(popup.container.querySelector(".artwork-lighting img")?.getAttribute("src")).toBe(artwork);
  expect(popup.container.querySelector(".art img")?.getAttribute("src")).toBe(artwork);
  popup.data.state.preview = { title: "試聴の曲", playing: false, loading: false, position: 0, duration: 5 };
  await popup.notify();
  expect(popup.container.querySelector(".artwork-lighting img")).toBeNull();
  popup.data.state.preview = undefined;
  popup.data.state.current.track.artwork = "https://untrusted.example.test/cover.png";
  await popup.notify();
  expect(popup.container.querySelector(".artwork-lighting img, .art img")).toBeNull();
});

it("opens the existing player tab from the popup", async () => {
  popup.data.state.playerTabOpen = true;
  await popup.mount();
  await popup.click("プレーヤーのタブを開く");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "open-player-tab" });
  expect(popup.open).not.toHaveBeenCalled();
});

it("shows track metadata as text and routes all playback buttons", async () => {
  popup.data.state.current = { track: { id: "fixture-track", title: "<img src=x>", artist: "<script>test</script>", artwork: "javascript:alert(1)", tags: [] }, liked: false, likedBy: 0 };
  await popup.mount();
  expect(popup.container.querySelector(".title")?.textContent).toBe("<img src=x>");
  expect(popup.container.querySelector(".metadata img, .metadata script, .art img")).toBeNull();
  expect(popup.container.querySelector('.playback-button--primary')?.getAttribute("aria-pressed")).toBe("false");
  for (const [label, cmd] of [["前へ", "prev"], ["再生", "toggle"], ["次へ", "next"], ["いいね", "like"]]) {
    await popup.click(label);
    expect(popup.sendMessage).toHaveBeenCalledWith(cmd === "toggle" ? { target: "background", type: "start-playback", playbackTarget: "tab", windowId: 2 } : { target: "background", type: "player-command", cmd });
  }
  popup.data.state.playing = true;
  popup.data.state.current.liked = true;
  await popup.notify();
  expect(popup.container.querySelector('.playback-button--primary')?.getAttribute("aria-label")).toBe("一時停止");
  expect(popup.container.querySelector('.playback-button--primary')?.getAttribute("aria-pressed")).toBe("true");
  expect(popup.container.querySelector('[aria-label="いいね"]')?.getAttribute("aria-pressed")).toBe("true");
});

const pageTrack = {
  pageTarget: "page-snapshot", trackId: "external:page-track", site: "YouTube", title: "ページの曲", artist: "投稿者",
  thumbnail: "data:image/jpeg;base64,AA==", playing: true, liked: false, inLibrary: false,
  media: { available: true as const, playing: true, position: 20, duration: 120, seekable: true, rate: 1, sampledAt: 1 },
};

it("shows the page song instead of a paused extension track and relays its own-tab and remote controls", async () => {
  popup.data.state.current = { track: { id: "extension-track", title: "拡張の曲", artist: "歌手", tags: [] }, liked: false, likedBy: 0 };
  popup.data.page = { ...pageTrack };
  await popup.mount();
  const section = () => popup.container.querySelector('[aria-label="再生中の曲"]')!;
  expect(section().querySelector(".title")?.textContent).toBe("ページの曲");
  expect(section().querySelector(".artist")?.textContent).toBe("投稿者");
  expect(section().querySelector(".art img")?.getAttribute("src")).toBe(pageTrack.thumbnail);
  expect(section().textContent).toContain("YouTube で再生中");
  expect(section().querySelector('[aria-label="前へ"], [aria-label="次へ"]')).toBeNull();
  const target = { target: "background", tabId: 5, pageTarget: pageTrack.pageTarget };
  await popup.click("一時停止");
  expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "popup-page-command", cmd: "pause" });
  await popup.click("＋ この曲を追加");
  expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "popup-add-page" });
  await popup.click("いいね");
  expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "popup-add-page", liked: true });
  popup.data.page = { ...pageTrack, remote: true, playing: false, liked: true, inLibrary: true,
    media: { ...pageTrack.media, playing: false } };
  await popup.notify();
  expect(section().textContent).toContain("別のタブの YouTube で一時停止中");
  expect(section().querySelector<HTMLButtonElement>(".page-actions button")?.disabled).toBe(true);
  await popup.click("再生");
  expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "popup-page-command", cmd: "play" });
  await popup.click("いいねを解除");
  expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "popup-add-page", liked: false });
  await popup.click("再生元のタブを開く");
  expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "popup-page-command", cmd: "focus" });
  // The previous extension track has its own explicit resume control.
  expect(popup.container.querySelector(".extension-resume")?.textContent).toContain("拡張の曲");
  await popup.click("▶ TC Jukebox で再生");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "start-playback", playbackTarget: "tab", windowId: 2 });
  popup.data.state.playing = true;
  await popup.notify();
  expect(section().querySelector(".title")?.textContent).toBe("拡張の曲");
  expect(section().querySelector('[aria-label="次へ"]')).not.toBeNull();
});

it("keeps the recommendation start available, and updates the page card when the snapshot changes or disappears", async () => {
  popup.data.page = { ...pageTrack, remote: true };
  await popup.mount();
  const title = () => popup.container.querySelector('[aria-label="再生中の曲"] .title')?.textContent;
  expect(title()).toBe(pageTrack.title);
  await popup.click("おすすめミックスを再生");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "start-playback", playbackTarget: "tab", windowId: 2 });
  popup.data.page = { ...pageTrack, title: "次の曲", pageTarget: "new-snapshot", thumbnail: "https://i.ytimg.com/vi/dummyVid001/default.jpg" };
  await popup.notify();
  expect(title()).toBe("次の曲");
  expect(popup.container.querySelector(".art img")).toBeNull();
  popup.data.state.preparing = true;
  await popup.notify();
  expect(title()).toBeUndefined();
  expect(popup.container.textContent).toContain("YouTube を準備しています…");
  popup.data.state.preparing = false;
  await popup.notify();
  expect(title()).toBe("次の曲");
  popup.data.page = undefined;
  await popup.notify();
  expect(title()).toBeUndefined();
  expect(popup.container.textContent).toContain("おすすめミックスを再生");
  popup.data.page = pageTrack;
  popup.data.settings.consent!.autoImport = false;
  await popup.notify();
  expect(title()).toBeUndefined();
});

it("uses the original page token and active tab for playlist picker requests", async () => {
  popup.data.page = { ...pageTrack, remote: true };
  await popup.mount();
  popup.sendMessage.mockImplementationOnce(async () => ({ ok: true, playlists: [{ id: "playlist", name: "好きな曲", containsTrack: false }] }));
  await popup.click("＋ プレイリストに追加");
  const target = { target: "background", trackId: pageTrack.trackId, pageTarget: pageTrack.pageTarget, tabId: 5 };
  expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "playlist-list", page: true });
  const picker = document.querySelector<HTMLElement>(".playlist-picker")!;
  try {
    const checkbox = picker.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await popup.act(async () => { checkbox.click(); });
    expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "playlist-add-page", id: "playlist" });
    // A change in displayed song must not silently retarget an open picker.
    popup.data.page = { ...pageTrack, pageTarget: "another-song", title: "別の曲" };
    await popup.notify();
    const name = picker.querySelector<HTMLInputElement>('input[type="text"]')!;
    name.value = "新しいリスト";
    await popup.act(async () => { picker.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true })); });
    expect(popup.sendMessage).toHaveBeenCalledWith({ ...target, type: "playlist-create-page", name: "新しいリスト" });
  } finally { picker.remove(); }
});

it("saves each scoped and global toggle immediately and reflects committed values", async () => {
  await popup.mount();
  for (const [label, scope] of [["このタブで表示", "tab"], ["このサイトで表示", "site"]]) {
    await popup.toggle(label);
    expect(popup.sendMessage).toHaveBeenCalledWith({
      target: "background", type: "popup-overlay", tabId: 5, scope, visible: false,
      ...(scope === "site" ? { host: "music.example.test" } : {}),
    });
    expect(popup.checkbox(label).checked).toBe(false);
  }
  for (const [label, key] of [["ミニプレーヤーを表示", "overlayEnabled"], ["新しい曲を匿名で共有する", "shareByDefault"], ["AI タグ付け", "aiTaggingEnabled"]]) {
    await popup.toggle(label);
    expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { [key]: false } });
    expect(popup.checkbox(label).checked).toBe(false);
  }
});

it("reflects settings updated by the dashboard through local storage changes", async () => {
  await popup.mount();
  popup.data.settings.autoImport = false;
  popup.data.settings.consent = { ...popup.data.settings.consent!, autoImport: false };
  popup.data.settings.playbackTarget = "panel";
  popup.data.settings.overlayHiddenSites = ["music.example.test"];
  await popup.storage();
  expect(popup.checkbox("聴いた曲を自動で取り込む").checked).toBe(false);
  expect(popup.container.querySelector('.segmented button[aria-pressed="true"]')?.textContent).toBe("サイドパネル");
  expect(popup.checkbox("このサイトで表示").checked).toBe(false);
});

it("disables tab and site settings with a reason when the URL has no web site", async () => {
  popup.query.mockResolvedValue([{ id: 5, windowId: 2, url: "chrome://extensions/" }]);
  await popup.mount();
  expect(popup.checkbox("このタブで表示").disabled).toBe(true);
  expect(popup.checkbox("このサイトで表示").disabled).toBe(true);
  expect(popup.checkbox("ミニプレーヤーを表示").disabled).toBe(false);
  expect(popup.container.querySelector("#site-unavailable")?.textContent).toContain("サイトを確認できない");
});

it("hides AI tagging until AI is configured", async () => {
  popup.data.settings.aiConfigured = false;
  await popup.mount();
  expect(popup.container.textContent).not.toContain("AI タグ付け");
  expect(popup.container.textContent).toContain("chrome://extensions/shortcuts");
});

it("keeps keyboard focus on a committed setting and exposes saving failures", async () => {
  await popup.mount();
  const setting = popup.checkbox("新しい曲を匿名で共有する");
  setting.focus();
  await popup.toggle("新しい曲を匿名で共有する");
  expect(document.activeElement).toBe(setting);
  popup.sendMessage.mockImplementationOnce(async () => ({ ok: false, error: "fixture save failure" }));
  await popup.toggle("新しい曲を匿名で共有する");
  expect(popup.container.querySelector('[role="status"]')?.textContent).toContain("fixture save failure");
  expect(setting.checked).toBe(false);
});

it("saves playback target immediately and exposes only the two private output choices", async () => {
  await popup.mount();
  const buttons = [...popup.container.querySelectorAll<HTMLButtonElement>(".segmented button")];
  expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
  expect(buttons.map(button => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["裏の YouTube タブ (ミニプレーヤーから操作)", "サイドパネル"]);
  await popup.click("サイドパネル");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { playbackTarget: "panel" } });
  expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
  expect(popup.container.querySelector('[role="dialog"]')).toBeNull();
});

it("guides undecided users to onboarding and disables recommendation playback", async () => {
  popup.data.state.consentPending = true;
  popup.data.state.recommendationsEnabled = false;
  popup.data.settings.consent = undefined;
  await popup.mount();
  const mix = [...popup.container.querySelectorAll("button")].find(button => button.textContent === "おすすめミックスを再生")!;
  expect(mix.disabled).toBe(true);
  await popup.click("はじめに");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "open-dashboard", welcome: true });
});

it("changes GLOBAL from quick settings after confirming library sharing", async () => {
  popup.data.settings.consent = { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false };
  await popup.mount();
  const radio = [...popup.container.querySelectorAll("label")].find(label => label.textContent === "匿名で共有")!.querySelector<HTMLInputElement>("input")!;
  await popup.act(async () => { radio.click(); });
  const save = [...popup.container.querySelectorAll("button")].find(button => button.textContent === "同意の設定を保存")!;
  expect(save.disabled).toBe(true);
  const selected = [...popup.container.querySelectorAll("label")].find(label => label.textContent?.startsWith("選んで共有"))!.querySelector<HTMLInputElement>("input")!;
  await popup.act(async () => { selected.click(); });
  await popup.click("同意の設定を保存");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "consent-update", global: "share", autoImport: false, allSites: false, shareLibrary: "selected" });
});
