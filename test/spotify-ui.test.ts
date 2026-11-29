// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { defaultSettings } from "../src/shared/storage";
import { popupFixture } from "./popup-fixture";

const builtIn = "0123456789abcdef0123456789abcdef";
const customId = "abcdef0123456789abcdef0123456789";
const trialError = "このアプリは現在 Spotify の試験モードのため、登録された利用者だけが使えます。";
let cleanup = () => undefined as void;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function dashboard(clientId = "", connected = false) {
  vi.resetModules();
  const { act } = await import("preact/test-utils");
  const { render } = await import("preact");
  const container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  history.replaceState(null, "", "/dashboard.html#settings/integrations");
  const settings = { ...defaultSettings, spotifyClientId: clientId };
  const data = {
    settings, consent: { version: 1, decidedAt: 1, global: "share", autoImport: false, allSites: false },
    ...(connected ? { spotifyAuth: { clientId: clientId || builtIn, accessToken: "dummy-access", refreshToken: "dummy-refresh", expiresAt: 1, displayName: "ダミー利用者" } } : {}),
  };
  const sendMessage = vi.fn(async (_message: unknown) => ({ ok: true }));
  vi.stubGlobal("chrome", {
    runtime: { id: "dummy-extension", sendMessage },
    identity: { getRedirectURL: () => "https://dummy.example.test/spotify" },
    storage: { local: { get: async () => structuredClone(data) }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => { await Promise.resolve(); });
  sendMessage.mockClear();
  cleanup = () => { render(null, container); container.remove(); vi.restoreAllMocks(); };
  const click = async (text: string) => {
    const node = [...container.querySelectorAll("button")].find(button => button.textContent === text)!;
    await act(async () => { node.click(); });
  };
  return { container, sendMessage, act, click };
}

function clientInput(container: HTMLElement) {
  return [...container.querySelectorAll("label")].find(label => label.firstChild?.textContent === "Spotify Client ID")?.querySelector("input");
}

it.each([true, false])("dashboard switches the built-in login UI (%s)", async enabled => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", enabled ? builtIn : "");
  const ui = await dashboard();
  const login = [...ui.container.querySelectorAll("button")].find(button => button.textContent === "Spotify でログイン")!;
  expect(login.disabled).toBe(!enabled);
  if (enabled) expect(clientInput(ui.container)).toBeUndefined();
  else expect(clientInput(ui.container)?.closest("details")?.querySelector("summary")?.textContent).toBe("詳細設定 (自分の Spotify アプリを使う)");
  if (enabled) {
    await ui.click("Spotify でログイン");
    expect(ui.sendMessage).toHaveBeenCalledWith({ target: "background", type: "spotify-connect" });
    expect(ui.sendMessage.mock.calls).toHaveLength(1);
  }
});

it("dashboard saves the custom choice before login and preserves an unsaved name", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", builtIn);
  const ui = await dashboard();
  const name = ui.container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
  await ui.click("一般");
  await ui.act(async () => {
    name.value = "編集中の名前";
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await ui.click("連携");
  const custom = [...ui.container.querySelectorAll("label")].find(label => label.textContent === "自分の Spotify Client ID を使う")!.querySelector("input")!;
  await ui.act(async () => {
    custom.click();
  });
  await ui.act(async () => {
    const input = clientInput(ui.container)!;
    input.value = customId;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await ui.click("Spotify でログイン");
  expect(ui.sendMessage.mock.calls.map(([message]) => message)).toEqual([
    { target: "background", type: "settings-update", settings: { spotifyClientId: customId } },
    { target: "background", type: "spotify-connect" },
  ]);
  expect(name.value).toBe("編集中の名前");
});

it("dashboard displays the account name and sends logout", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", builtIn);
  const ui = await dashboard(customId, true);
  expect(ui.container.textContent).toContain("ログイン中 (ダミー利用者)");
  expect(clientInput(ui.container)?.value).toBe(customId);
  await ui.click("ログアウト");
  expect(ui.sendMessage).toHaveBeenCalledWith({ target: "background", type: "spotify-disconnect" });
});

it("dashboard switches a custom app back to the built-in app", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", builtIn);
  const ui = await dashboard(customId, true);
  const checkbox = [...ui.container.querySelectorAll("label")].find(label => label.textContent === "自分の Spotify Client ID を使う")!.querySelector("input")!;
  await ui.act(async () => { checkbox.click(); });
  await ui.act(async () => { await Promise.resolve(); });
  expect(ui.sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { spotifyClientId: "" } });
  expect(clientInput(ui.container)).toBeUndefined();
});

it("dashboard can clear the saved custom app when no built-in app exists", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", "");
  const ui = await dashboard(customId, true);
  await ui.act(async () => {
    const input = clientInput(ui.container)!;
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await ui.click("Spotify の設定を保存");
  expect(ui.sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { spotifyClientId: "" } });
});

it("dashboard keeps the active login while a different app is only a draft", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", builtIn);
  const ui = await dashboard("", true);
  const checkbox = [...ui.container.querySelectorAll("label")].find(label => label.textContent === "自分の Spotify Client ID を使う")!.querySelector("input")!;
  await ui.act(async () => { checkbox.click(); });
  expect(ui.container.textContent).toContain("ログイン中 (ダミー利用者)");
  expect(ui.sendMessage).not.toHaveBeenCalled();
});

it("dashboard keeps an unsaved Spotify client ID across settings tabs", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", "");
  const ui = await dashboard();
  await ui.act(async () => {
    const input = clientInput(ui.container)!;
    input.value = customId;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await ui.click("一般");
  await ui.click("連携");
  expect(clientInput(ui.container)?.value).toBe(customId);
  expect(ui.sendMessage).not.toHaveBeenCalled();
});

it("dashboard offers manual URI copying if clipboard access is unavailable", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", "");
  const ui = await dashboard();
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue(undefined as never);
  await ui.click("URI をコピー");
  expect(ui.container.textContent).toContain("URI を選択してコピーしてください。");
});

it.each([true, false])("popup switches the built-in login UI (%s)", async enabled => {
  const ui = await popupFixture();
  cleanup = ui.cleanup;
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", enabled ? builtIn : "");
  await ui.mount();
  const login = [...ui.container.querySelectorAll("button")].find(button => button.textContent === "Spotify でログイン")!;
  expect(login.disabled).toBe(!enabled);
  expect(Boolean(clientInput(ui.container))).toBe(!enabled);
  if (enabled) {
    await ui.click("Spotify でログイン");
    expect(ui.sendMessage).toHaveBeenCalledWith({ target: "background", type: "spotify-connect" });
  }
});

it("popup reflects the account and logs out through background", async () => {
  const ui = await popupFixture();
  cleanup = ui.cleanup;
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", builtIn);
  ui.data.spotify = { connected: true, clientId: customId, displayName: "ダミー利用者" };
  await ui.mount();
  expect(ui.container.textContent).toContain("ログイン中 (ダミー利用者)");
  expect(clientInput(ui.container)?.value).toBe(customId);
  await ui.click("ログアウト");
  expect(ui.sendMessage).toHaveBeenCalledWith({ target: "background", type: "spotify-disconnect" });
});

it("popup displays a saved registration error when reopened", async () => {
  const ui = await popupFixture();
  cleanup = ui.cleanup;
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", builtIn);
  ui.data.spotify = { connected: false, clientId: "", error: trialError };
  await ui.mount();
  expect(ui.container.querySelector('[role="alert"]')?.textContent).toBe(trialError);
});

it("dashboard displays an unregistered-user login failure", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", builtIn);
  const ui = await dashboard();
  ui.sendMessage.mockResolvedValueOnce({ ok: false, error: trialError } as never);
  await ui.click("Spotify でログイン");
  expect(ui.container.querySelector('[role="alert"]')?.textContent).toBe(trialError);
});
