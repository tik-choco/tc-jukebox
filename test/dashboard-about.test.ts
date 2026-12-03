// @vitest-environment happy-dom
import { h, render } from "preact";
import { afterEach, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../src/core/constants";
import { AboutSection } from "../src/dashboard/about";
import { BUILD_ID, REPOSITORY_URL } from "../src/shared/build-info";

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("shows the extension version, protocol version, build and the repository link", () => {
  vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "9.8.7" }) } });
  const container = document.createElement("div");
  document.body.append(container);
  render(h(AboutSection, {}), container);
  const values = [...container.querySelectorAll("dd")].map(node => node.textContent);
  expect(values).toEqual(["9.8.7", String(PROTOCOL_VERSION), BUILD_ID]);
  const link = container.querySelector("a")!;
  expect(link.href).toBe(REPOSITORY_URL);
  expect(link.target).toBe("_blank");
  expect(link.rel).toBe("noreferrer");
});

it("falls back to the dev build id outside the bundler and tolerates a missing manifest", () => {
  expect(BUILD_ID).toBe("dev");
  vi.stubGlobal("chrome", { runtime: {} });
  const container = document.createElement("div");
  render(h(AboutSection, {}), container);
  expect(container.querySelector("dd")!.textContent).toBe("不明");
});

it.each([
  ["en-US", "About this extension", ["Version", "Protocol", "Build"], "Unknown", "View the source code on GitHub"],
  ["zh-CN", "关于此扩展程序", ["版本", "协议", "构建"], "未知", "在 GitHub 上查看源代码"],
] as const)("shows the About section in %s", (locale, heading, labels, unknown, link) => {
  vi.stubGlobal("chrome", { runtime: {}, i18n: { getUILanguage: () => locale } });
  const container = document.createElement("div");
  render(h(AboutSection, {}), container);
  expect(container.querySelector("h2")!.textContent).toBe(heading);
  expect([...container.querySelectorAll("dt")].map(node => node.textContent)).toEqual(labels);
  expect(container.querySelector("dd")!.textContent).toBe(unknown);
  expect(container.querySelector("a")!.textContent).toBe(link);
  expect(container.textContent).not.toMatch(/[ぁ-んァ-ヶ]/);
});

it.each(["ja", "en-US", "zh-CN"])("credits metadata sources in %s", locale => {
  vi.stubGlobal("chrome", { runtime: {}, i18n: { getUILanguage: () => locale } });
  const container = document.createElement("div");
  render(h(AboutSection, {}), container);
  const license = container.querySelector<HTMLAnchorElement>('a[href="https://creativecommons.org/licenses/by-nc-sa/3.0/"]');
  expect(license?.textContent).toBe("CC BY-NC-SA 3.0");
  expect(container.textContent).toContain("MusicBrainz");
  expect(container.textContent).toContain("iTunes Search API");
});
