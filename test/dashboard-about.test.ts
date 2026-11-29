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
