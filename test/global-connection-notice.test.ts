// @vitest-environment happy-dom
import { h, render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../public/_locales/en/messages.json";
import ja from "../public/_locales/ja/messages.json";
import zh from "../public/_locales/zh_CN/messages.json";
import { GlobalConnectionNotice } from "../src/shared/global-connection-notice";

afterEach(() => vi.unstubAllGlobals());

describe.each([
  { locale: "ja", catalog: ja },
  { locale: "en-US", catalog: en },
  { locale: "zh_CN", catalog: zh },
])("GLOBAL connection notice in $locale", ({ locale, catalog }) => {
  it.each([
    { state: "not-participating", paragraphs: [] },
    { state: "connected", paragraphs: [] },
    { state: "connecting", paragraphs: [catalog.globalConnectionConnecting.message] },
    { state: "failed-or-stalled", paragraphs: [
      catalog.globalConnectionFailed.message,
      catalog.globalConnectionNetworkCause.message,
      catalog.globalConnectionNetworkHint.message,
    ] },
  ] as const)("renders $state", ({ state, paragraphs }) => {
    vi.stubGlobal("chrome", { i18n: { getUILanguage: () => locale } });
    const container = document.createElement("div");
    render(h(GlobalConnectionNotice, { state, pending: false, onRetry: () => {} }), container);

    expect([...container.querySelectorAll('[role="status"] p')].map(p => p.textContent)).toEqual(paragraphs);
    expect(container.querySelector("button")?.textContent).toBe(
      state === "failed-or-stalled" ? catalog.globalConnectionRetry.message : undefined,
    );
    if (paragraphs.length === 0) expect(container.textContent).toBe("");
  });
});
