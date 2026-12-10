// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { createCreditsStore, TrackCreditsDetails } from "../src/dashboard/track-credits";
import type { TrackCreditsResult } from "../src/shared/messages";

let root: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("chrome", { i18n: { getUILanguage: () => "en" }, runtime: { sendMessage: vi.fn() } });
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
});

async function openDetails() {
  const details = root.querySelector("details")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
}

it("requests credits only when opened and shows names as text by role", async () => {
  const request = vi.fn(async (): Promise<TrackCreditsResult> => ({ ok: true, complete: true, credits: [
    { role: "writer", names: ["<b>A</b>", "B"] }, { role: "producer", names: ["C"] },
  ] }));
  const store = createCreditsStore(request);
  await act(async () => render(h(TrackCreditsDetails, { store, trackId: "yt:a" }), root));
  expect(request).not.toHaveBeenCalled();
  expect(root.querySelector("summary")?.textContent).toBe("Credits");
  await openDetails();
  expect(request).toHaveBeenCalledWith({ target: "background", type: "track-credits", trackId: "yt:a" });
  expect([...root.querySelectorAll("dt")].map(item => item.textContent)).toEqual(["Words & music", "Producer"]);
  expect(root.querySelector("dd")?.textContent).toBe("<b>A</b>, B");
  expect(root.querySelector("b")).toBeNull();
  expect(root.querySelector("a")).toBeNull();
  await openDetails();
  expect(request).toHaveBeenCalledOnce();
});

it("removes the section when no credits are found", async () => {
  const store = createCreditsStore(async () => ({ ok: true, complete: true, credits: [] }));
  await act(async () => render(h(TrackCreditsDetails, { store, trackId: "yt:a" }), root));
  await openDetails();
  expect(root.querySelector("details")).toBeNull();
});

it("shows a short error and asks again the next time it is opened", async () => {
  const request = vi.fn<() => Promise<TrackCreditsResult>>()
    .mockResolvedValueOnce({ ok: false, error: "failed" })
    .mockResolvedValueOnce({ ok: true, complete: true, credits: [{ role: "composer", names: ["A"] }] });
  const store = createCreditsStore(request);
  await act(async () => render(h(TrackCreditsDetails, { store, trackId: "yt:a" }), root));
  await openDetails();
  expect(root.querySelector(".track-credits-status")?.textContent).toBe("Couldn't load. Open again to retry.");
  await openDetails();
  expect(request).toHaveBeenCalledTimes(2);
  expect(root.querySelector("dt")?.textContent).toBe("Music");
});

it("updates a row from saved credits without a lookup", async () => {
  const request = vi.fn(async (): Promise<TrackCreditsResult> => ({ ok: true, complete: true, credits: [{ role: "lyricist", names: ["A"] }] }));
  const store = createCreditsStore(request);
  await act(async () => render(h(TrackCreditsDetails, { store, trackId: "yt:a" }), root));
  await act(() => store.refreshCached("yt:a"));
  expect(request).toHaveBeenCalledWith({ target: "background", type: "track-credits", trackId: "yt:a", cachedOnly: true });
  await openDetails();
  expect(request).toHaveBeenCalledOnce();
  expect(root.querySelector("dt")?.textContent).toBe("Lyrics");
});

it("drops every row and late replies on reset", async () => {
  let answer!: (reply: TrackCreditsResult) => void;
  const request = vi.fn(() => new Promise<TrackCreditsResult>(resolve => { answer = resolve; }));
  const store = createCreditsStore(request);
  await act(async () => render(h(TrackCreditsDetails, { store, trackId: "yt:a" }), root));
  await openDetails();
  expect(store.get("yt:a").status).toBe("loading");
  await act(async () => store.reset());
  await act(async () => answer({ ok: true, complete: true, credits: [] }));
  expect(store.get("yt:a").status).toBe("idle");
  expect(root.querySelector("details")).not.toBeNull();
});

it("leaves a row closed and unchanged when nothing is saved yet", async () => {
  const request = vi.fn(async (): Promise<TrackCreditsResult> => ({ ok: true, complete: false, credits: [] }));
  const store = createCreditsStore(request);
  await store.refreshCached("yt:a");
  expect(store.get("yt:a").status).toBe("idle");
});
