import { constants } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { browsers, findBrowser } from "../scripts/install-dev.mjs";

function availableAt(...paths) {
  return vi.fn((candidate) => {
    if (!paths.includes(candidate)) throw new Error("unavailable");
  });
}

describe("development installer browser resolution", () => {
  it("uses each browser's extension management page", () => {
    expect(browsers.chrome.page).toBe("chrome://extensions");
    expect(browsers.edge.page).toBe("edge://extensions");
    expect(browsers.brave.page).toBe("brave://extensions");
  });

  it.each([
    ["chrome", "Google\\Chrome\\Application\\chrome.exe"],
    ["edge", "Microsoft\\Edge\\Application\\msedge.exe"],
    ["brave", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
  ])("resolves %s in Program Files on Windows", (browser, suffix) => {
    const executable = `C:\\Program Files\\${suffix}`;
    const access = availableAt(executable);
    expect(findBrowser(browser, {
      platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, access,
    })).toBe(executable);
    expect(access).toHaveBeenCalledWith(executable, constants.F_OK);
  });

  it("falls back to the per-user Brave installation", () => {
    const executable = "C:\\Users\\test\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
    const access = availableAt(executable);
    expect(findBrowser("brave", {
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local" },
      access,
    })).toBe(executable);
    expect(access.mock.calls[0][0]).toBe("C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe");
  });

  it("resolves the macOS Brave application executable", () => {
    const executable = "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
    const access = availableAt(executable);
    expect(findBrowser("brave", { platform: "darwin", env: {}, access })).toBe(executable);
    expect(access).toHaveBeenCalledWith(executable, constants.X_OK);
  });

  it.each(["brave-browser", "brave"])("resolves %s on the Linux PATH", (command) => {
    const executable = `/usr/bin/${command}`;
    expect(findBrowser("brave", {
      platform: "linux", env: { PATH: "/usr/local/bin:/usr/bin" }, access: availableAt(executable),
    })).toBe(executable);
  });

  it("prefers brave-browser when both Linux commands exist", () => {
    expect(findBrowser("brave", {
      platform: "linux", env: { PATH: "/usr/bin" },
      access: availableAt("/usr/bin/brave-browser", "/usr/bin/brave"),
    })).toBe("/usr/bin/brave-browser");
  });

  it("returns no executable when candidates are absent or inaccessible", () => {
    expect(findBrowser("brave", {
      platform: "linux", env: { PATH: "/usr/bin" }, access: availableAt(),
    })).toBeUndefined();
    expect(findBrowser("brave", { platform: "win32", env: {}, access: availableAt() })).toBeUndefined();
    expect(findBrowser("brave", { platform: "linux", env: {}, access: availableAt() })).toBeUndefined();
  });

  it("rejects unsupported browser names without probing the filesystem", () => {
    const access = availableAt();
    expect(findBrowser("firefox", { access })).toBeUndefined();
    expect(findBrowser("toString", { access })).toBeUndefined();
    expect(access).not.toHaveBeenCalled();
  });
});
