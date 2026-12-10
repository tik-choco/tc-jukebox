// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { PlaylistsPanel } from "../src/dashboard/playlists";
import type { PlaylistSend } from "../src/dashboard/playlist-picker";
import { emptyPlaylists } from "../src/shared/playlists";
import { MOOD_PRESETS, moodPreset, moodPresetsAvailability } from "../src/shared/mood-presets";
import type { MoodPresetId } from "../src/shared/mood-presets";
import type { SmartPlaylist, SmartPlaylistStore } from "../src/shared/smart-playlists";
import type { LibraryEntry } from "../src/core/types";

vi.mock("../src/shared/mood-presets", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/shared/mood-presets")>();
  return { ...actual, moodPresetsAvailability: vi.fn(actual.moodPresetsAvailability) };
});

let container: HTMLDivElement;
const send = vi.fn<PlaylistSend>();
const openLibrary = vi.fn();
const entry = (number: number, tags: string[]): LibraryEntry => ({
  track: { id: `yt:dummyMood${String(number).padStart(3, "0")}`, title: `Dummy ${number}`, artist: "Dummy", tags },
  liked: false, disliked: false, plays: 0, skips: 0, addedAt: number, shared: false,
});
// 12 metal tracks (workout), 3 ambient tracks (chill, few) and one untagged track.
const library = [...Array.from({ length: 12 }, (_, index) => entry(index + 1, ["metal"])),
  ...Array.from({ length: 3 }, (_, index) => entry(index + 20, ["ambient"])), entry(30, ["dummy-unknown-tag"])];
let smart: SmartPlaylistStore;

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container);
  send.mockReset().mockResolvedValue(true);
  openLibrary.mockReset();
  vi.mocked(moodPresetsAvailability).mockClear();
  smart = { items: {}, deleted: {}, prunedBefore: 0 };
});
afterEach(() => { render(null, container); container.remove(); });

const radioReady = { workout: true, chill: true };
async function mount(props: { library?: LibraryEntry[]; following?: boolean; pending?: boolean; radio?: Partial<Record<MoodPresetId, boolean>> } = {}) {
  await act(async () => render(h(PlaylistsPanel, { playlists: emptyPlaylists(), smartPlaylists: smart, library: props.library ?? library,
    pending: props.pending ?? false, following: props.following ?? false, presetRadioAvailable: props.radio ?? radioReady, send, openLibrary }), container));
}
const card = (id: string) => container.querySelector<HTMLElement>(`.mood-preset-card[data-preset="${id}"]`)!;
const status = (id: string) => card(id).querySelector("p")!.textContent;
const play = (id: string) => card(id).querySelector<HTMLButtonElement>("button.tonal")!;
const cardButton = (id: string, text: string) => [...card(id).querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text)!;
const edit = (id: string) => cardButton(id, "編集して保存");
const radio = (id: string) => cardButton(id, "ラジオで聴く");
async function input(element: HTMLInputElement | HTMLSelectElement, value: string, event = element instanceof HTMLSelectElement ? "change" : "input") {
  await act(async () => { element.value = value; element.dispatchEvent(new Event(event, { bubbles: true })); });
}
async function submit() {
  await act(async () => { container.querySelector(".smart-playlist-editor")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

it("shows every preset with its count, a few-tracks note and the reason for an empty result", async () => {
  await mount();
  expect(container.querySelector(".mood-presets h2")!.textContent).toBe("気分から選ぶ");
  expect(container.querySelector(".mood-presets")!.textContent).toContain("軸はタグからの推定で、音を解析したものではありません。");
  expect([...container.querySelectorAll(".mood-preset-card h3")].map(item => item.textContent))
    .toEqual(["集中", "運動", "落ち着き", "明るい気分", "しっとり", "アコースティック"]);
  expect(status("workout")).toBe("12 曲");
  expect(status("chill")).toBe("当てはまる曲が 3 曲 (少なめ)");
  expect(status("focus")).toBe("この条件に当てはまる曲がありません。");
  expect(play("workout").disabled).toBe(false);
  expect(play("chill").disabled).toBe(false);
  expect(play("focus").disabled).toBe(true);
  expect(play("focus").getAttribute("aria-describedby")).toBe(card("focus").querySelector("p")!.id);
  expect(container.querySelector(".mood-presets-help")).toBeNull();
});

it("explains when no track has a tag with a known position and links to the library", async () => {
  await mount({ library: [entry(1, ["dummy-unknown-tag"]), entry(2, [])] });
  for (const preset of MOOD_PRESETS) {
    expect(status(preset.id)).toBe("ジャンルや雰囲気のタグを持つ曲がライブラリにありません。");
    expect(play(preset.id).disabled).toBe(true);
  }
  expect(container.querySelector(".mood-presets-help")!.textContent).toContain("「情報を補完」");
  await act(async () => container.querySelector<HTMLButtonElement>(".mood-presets-help button")!.click());
  expect(openLibrary).toHaveBeenCalledOnce();
});

it("plays a preset on the spot, including a small one, without saving it", async () => {
  await mount();
  expect(play("workout").getAttribute("aria-label")).toBe("「運動」を再生");
  await act(async () => play("workout").click());
  expect(send).toHaveBeenLastCalledWith({ type: "play", source: "mood:workout" }, "「運動」の再生を開始しました。");
  await act(async () => play("chill").click());
  expect(send).toHaveBeenLastCalledWith({ type: "play", source: "mood:chill" }, "「落ち着き」の再生を開始しました。");
  expect(send.mock.calls.some(([message]) => message.type.startsWith("smart-playlist-"))).toBe(false);
});

it("keeps presets focusable but inactive while following a host", async () => {
  await mount({ following: true });
  for (const button of [play("workout"), radio("workout")]) {
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const reasons = button.getAttribute("aria-describedby")!.split(" ").map(id => document.getElementById(id)!.textContent);
    expect(reasons).toContain("一緒に聴いている間は、ホストだけが再生を始められます。");
    await act(async () => button.click());
  }
  expect(send).not.toHaveBeenCalled();
});

it("starts a radio from a preset card only when the radio has enough candidates, and says why not", async () => {
  // With an empty library, recommendations and friends may still be enough for a radio.
  await mount({ library: [], radio: { focus: true } });
  expect(radio("focus").disabled).toBe(false);
  expect(radio("focus").getAttribute("aria-label")).toBe("「集中」をラジオで聴く");
  await act(async () => radio("focus").click());
  expect(send).toHaveBeenLastCalledWith({ type: "radio-start", seed: { kind: "preset", id: "focus" } }, "ラジオを始めました。");
  // Library matches alone do not make a radio available.
  await mount({ radio: { workout: false } });
  for (const id of ["workout", "acoustic"]) {
    expect(radio(id).disabled).toBe(true);
    expect(document.getElementById(radio(id).getAttribute("aria-describedby")!)!.textContent).toBe("ラジオに使える曲が足りません。");
  }
  await act(async () => radio("workout").click());
  expect(send).toHaveBeenCalledTimes(1);
});

it("opens a new smart playlist prefilled from a preset without changing the preset", async () => {
  const original = structuredClone(moodPreset("focus").definition);
  await mount();
  await act(async () => edit("focus").click());
  expect(container.querySelector(".mood-presets")).toBeNull();
  const form = container.querySelector<HTMLFormElement>(".smart-playlist-editor")!;
  expect(form.querySelector<HTMLInputElement>('input[maxlength="80"]')!.value).toBe("集中");
  const axes = [...form.querySelectorAll<HTMLInputElement>('.smart-rule input[type="number"]')];
  expect(axes.map(item => item.value)).toEqual(["-0.70", "0.20", "-0.50", "0.50"]);
  await input(axes[0], "-0.6");
  await act(async () => { axes[0].dispatchEvent(new Event("change", { bubbles: true })); });
  await submit();
  expect(send).toHaveBeenLastCalledWith({ type: "smart-playlist-create", name: "集中",
    definition: { ...original, rules: [{ field: "energyMin", value: -0.6 }, ...original.rules.slice(1)] } }, expect.any(String));
  expect(moodPreset("focus").definition).toEqual(original);
});

it("blocks saving a preset as a smart playlist at the 200 limit", async () => {
  const item = (index: number): SmartPlaylist => ({ id: `dummy-${index}`, name: `Dummy ${index}`, visibility: "private", createdAt: 1, updatedAt: 1,
    definition: { mode: "and", rules: [{ field: "liked", value: true }], sort: "added-desc", limit: 10 } });
  smart = { items: Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`dummy-${index}`, item(index)])), deleted: {}, prunedBefore: 0 };
  await mount();
  expect(edit("workout").disabled).toBe(true);
  expect(document.getElementById(edit("workout").getAttribute("aria-describedby")!)!.textContent).toBe("スマートプレイリストは 200 件まで作成できます。");
});

it("computes availability once per library", async () => {
  await mount();
  await mount({ pending: true });
  await mount({ following: true });
  expect(moodPresetsAvailability).toHaveBeenCalledTimes(1);
  await mount({ library: [...library] });
  expect(moodPresetsAvailability).toHaveBeenCalledTimes(2);
});

it("adds and edits axis rules and refuses a lower bound above the upper bound in AND", async () => {
  await mount();
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === "スマートプレイリストを作成")!.click());
  const form = () => container.querySelector<HTMLFormElement>(".smart-playlist-editor")!;
  await input(form().querySelector<HTMLInputElement>('input[maxlength="80"]')!, "Dummy axes");
  await input(form().querySelector<HTMLSelectElement>(".smart-rule select")!, "energyMin");
  await act(async () => [...form().querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === "条件を追加")!.click());
  await input(form().querySelectorAll<HTMLElement>(".smart-rule")[1].querySelector("select")!, "energyMax");
  const [min, max] = [...form().querySelectorAll<HTMLInputElement>('.smart-rule input[type="number"]')];
  expect(min.closest("label")!.textContent).toContain("エネルギー: 穏やか -1 ↔ +1 激しい");
  expect(min.getAttribute("aria-label")).toBe("条件 1: エネルギーの下限 (エネルギー: 穏やか -1 ↔ +1 激しい)");
  expect(max.getAttribute("aria-label")).toBe("条件 2: エネルギーの上限 (エネルギー: 穏やか -1 ↔ +1 激しい)");
  expect(min.hasAttribute("aria-invalid")).toBe(false);
  await input(min, "0.5");
  await input(max, "0.2");
  await submit();
  expect(send).not.toHaveBeenCalled();
  const alert = form().querySelector('[role="alert"]')!;
  expect(alert.textContent).toBe("「全て満たす」では、同じ軸の下限を上限以下にしてください。");
  for (const axis of [min, max]) {
    expect(axis.getAttribute("aria-invalid")).toBe("true");
    expect(axis.getAttribute("aria-describedby")).toBe(alert.id);
  }
  await input(max, "0.55");
  expect(form().querySelector('[role="alert"]')).toBeNull();
  expect(min.hasAttribute("aria-invalid") || max.hasAttribute("aria-describedby")).toBe(false);
  await submit();
  expect(send).toHaveBeenLastCalledWith({ type: "smart-playlist-create", name: "Dummy axes", definition: { mode: "and", sort: "added-desc", limit: 100,
    rules: [{ field: "energyMin", value: 0.5 }, { field: "energyMax", value: 0.55 }] } }, expect.any(String));
});
