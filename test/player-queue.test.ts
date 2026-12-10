import { describe, expect, it, vi } from "vitest";
import type { Track } from "../src/core/types";
import type { PlayerState } from "../src/shared/storage";
import { appendRadioTracks, limitQueue, mutateQueue, shuffleQueue } from "../src/background/player-queue";

const track = (number: number): Track => ({ id: `yt:dummyVid00${number}`, youtubeId: `dummyVid00${number}`, title: `曲${number}`, artist: "ダミー", tags: [] });
const initial = (): PlayerState => ({ queue: [0, 1, 2, 3].map(track), queueIndex: 1, source: "library" });

describe("キューの編集と順序", () => {
  it("次に再生と末尾追加は同じ曲の重複を保持する", () => {
    const next = mutateQueue(initial(), { type: "queue-add", tracks: [track(1)], next: true });
    const end = mutateQueue(next, { type: "queue-add", tracks: [track(1)] });
    expect(end.queue.map(item => item.title)).toEqual(["曲0", "曲1", "曲1", "曲2", "曲3", "曲1"]);
    expect(end.queueIndex).toBe(1);
    expect(mutateQueue({ queue: [], queueIndex: -1, source: "mix" }, { type: "queue-add", tracks: [track(0)] }).queueIndex).toBe(0);
  });
  it.each([[0, 0], [2, 1], [1, 1], [3, 1]])("位置 %i を削除して現在位置を %i にする", (index, expected) => {
    const next = mutateQueue(initial(), { type: "queue-remove", index });
    expect(next.queueIndex).toBe(expected);
    expect(next.queue).toHaveLength(3);
    expect(next.queue[expected].title).toBe(index === 1 ? "曲2" : "曲1");
  });
  it("現在の最後の曲を削除すると直前の曲を選ぶ", () => {
    expect(mutateQueue({ ...initial(), queueIndex: 3 }, { type: "queue-remove", index: 3 }).queueIndex).toBe(2);
  });
  it.each([[1, 3, 3], [3, 0, 2], [0, 3, 0]])("%i → %i の移動に現在位置が追従する", (from, to, current) => {
    const next = mutateQueue(initial(), { type: "queue-move", from, to });
    expect(next.queueIndex).toBe(current);
    expect(next.queue[current].title).toBe("曲1");
  });
  it("消去は現在の曲だけを残す", () => {
    expect(mutateQueue(initial(), { type: "queue-clear" })).toMatchObject({ queue: [track(1)], queueIndex: 0 });
  });
  it("500 曲の上限と不正な位置・曲・真偽値を拒否する", () => {
    const full = { ...initial(), queue: Array.from({ length: 500 }, () => track(0)) };
    expect(() => mutateQueue(full, { type: "queue-add", tracks: [track(0)] })).toThrow();
    for (const index of [-1, 4, 0.5, NaN, Infinity]) {
      expect(() => mutateQueue(initial(), { type: "queue-remove", index })).toThrow();
      expect(() => mutateQueue(initial(), { type: "queue-move", from: 0, to: index })).toThrow();
    }
    expect(() => mutateQueue(initial(), { type: "queue-add", tracks: [{ ...track(0), youtubeId: "invalid" }] })).toThrow();
    expect(() => mutateQueue(initial(), { type: "queue-add", tracks: [track(0)], next: 1 as unknown as boolean })).toThrow();
  });
  it("シャッフル中の現在の重複曲を固定し、解除で元の出現順に戻す", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const source = { ...initial(), queue: [track(0), track(1), track(1), track(3)], queueIndex: 2 };
    const next = shuffleQueue(source, true);
    expect(next.queueIndex).toBe(2);
    expect(next.queueOrder?.[2]).toBe(2);
    expect(next.queue).not.toEqual(source.queue);
    const restored = shuffleQueue(next, false);
    expect(restored.queue).toEqual(source.queue);
    expect(restored.queueIndex).toBe(2);
    random.mockRestore();
  });
  it("シャッフル中の追加・削除・移動後も解除できる", () => {
    let state = shuffleQueue(initial(), true);
    state = mutateQueue(state, { type: "queue-add", tracks: [track(4)], next: true });
    state = mutateQueue(state, { type: "queue-move", from: 2, to: 0 });
    state = mutateQueue(state, { type: "queue-remove", index: state.queue.findIndex(item => item.title === "曲3") });
    const restored = shuffleQueue(state, false);
    expect(restored.queue.map(item => item.title)).toEqual(["曲0", "曲1", "曲4", "曲2"]);
    expect(restored.queue[restored.queueIndex].title).toBe("曲1");
  });
  it("既存の長いキューは現在の曲を含む500曲に絞る", () => {
    const queue = Array.from({ length: 700 }, (_, index) => ({ ...track(0), title: String(index) }));
    const state = shuffleQueue({ queue, queueIndex: 650, source: "mix" }, true);
    const limited = limitQueue(state);
    expect(limited.queue).toHaveLength(500);
    expect(limited.queue[limited.queueIndex].title).toBe("650");
    expect(new Set(limited.queueOrder).size).toBe(500);
    expect(Math.max(...limited.queueOrder!)).toBe(499);
  });
});

describe("ラジオのキュー", () => {
  const radio = (): PlayerState => ({ ...initial(), source: "radio" });
  it("ラジオ中の追加・削除・移動では radio のまま、消去で mix に戻す", () => {
    expect(mutateQueue(radio(), { type: "queue-add", tracks: [track(4)] }).source).toBe("radio");
    expect(mutateQueue(radio(), { type: "queue-add", tracks: [track(4)], next: true }).source).toBe("radio");
    expect(mutateQueue(radio(), { type: "queue-remove", index: 0 }).source).toBe("radio");
    expect(mutateQueue(radio(), { type: "queue-move", from: 0, to: 3 }).source).toBe("radio");
    expect(mutateQueue(radio(), { type: "queue-clear" }).source).toBe("mix");
  });
  it("ラジオ以外は今までどおり mix にする", () => {
    for (const source of ["library", "friend", "playlist:dummy"] as const) {
      const state = { ...initial(), source };
      expect(mutateQueue(state, { type: "queue-add", tracks: [track(4)] }).source).toBe("mix");
      expect(mutateQueue(state, { type: "queue-remove", index: 0 }).source).toBe("mix");
      expect(mutateQueue(state, { type: "queue-move", from: 0, to: 3 }).source).toBe("mix");
    }
  });
  it("補充は末尾に足し、シャッフル中は続きの順位を足す", () => {
    expect(appendRadioTracks(radio(), [track(4), track(5)])).toEqual({ ...radio(), queue: [0, 1, 2, 3, 4, 5].map(track) });
    const shuffled = { ...radio(), queueOrder: [3, 1, 0, 2] };
    const next = appendRadioTracks(shuffled, [track(4), track(5)]);
    expect(next.queueOrder).toEqual([3, 1, 0, 2, 4, 5]);
    expect(next.queueIndex).toBe(1);
    expect(shuffleQueue(next, false).queue.map(item => item.title)).toEqual(["曲2", "曲1", "曲3", "曲0", "曲4", "曲5"]);
  });
  it("500 曲を超えると流し終えた先頭側を落とし、現在位置と順位を保つ", () => {
    const queue = Array.from({ length: 495 }, (_, index) => ({ ...track(0), id: `yt:dummy-${index}`, title: String(index) }));
    const queueOrder = queue.map((_, index) => 494 - index);
    const state: PlayerState = { queue, queueIndex: 300, source: "radio", queueOrder };
    const added = Array.from({ length: 10 }, (_, index) => ({ ...track(0), id: `yt:dummy-new-${index}`, title: `new-${index}` }));
    const next = appendRadioTracks(state, added);
    expect(next.queue).toHaveLength(500);
    expect(next.queue[0].title).toBe("5");
    expect(next.queueIndex).toBe(295);
    expect(next.queue[next.queueIndex].title).toBe("300");
    expect(next.queue.at(-1)?.title).toBe("new-9");
    expect([...next.queueOrder!].sort((a, b) => a - b)).toEqual(Array.from({ length: 500 }, (_, index) => index));
    expect(next.queueOrder!.slice(-10)).toEqual(Array.from({ length: 10 }, (_, index) => 490 + index));
    expect(next.queueOrder![0]).toBe(489);
  });
  it("500 曲に近いラジオでも追加を受け入れ、流し終えた先頭側を落とす", () => {
    const queue = Array.from({ length: 500 }, (_, index) => ({ ...track(0), id: `yt:dummy-${index}`, title: String(index) }));
    const state: PlayerState = { queue, queueIndex: 10, source: "radio", queueOrder: queue.map((_, index) => index) };
    const next = mutateQueue(state, { type: "queue-add", tracks: [track(1), track(2)], next: true });
    expect(next.queue).toHaveLength(500);
    expect(next.source).toBe("radio");
    expect(next.queue[0].title).toBe("2");
    expect(next.queueIndex).toBe(8);
    expect(next.queue[next.queueIndex].title).toBe("10");
    expect(next.queue.slice(9, 11).map(item => item.title)).toEqual(["曲1", "曲2"]);
    expect([...next.queueOrder!].sort((a, b) => a - b)).toEqual(Array.from({ length: 500 }, (_, index) => index));
    expect(shuffleQueue(next, false).queue.map(item => item.title).slice(7, 11)).toEqual(["9", "10", "曲1", "曲2"]);
    const end = mutateQueue({ ...state, queueOrder: undefined }, { type: "queue-add", tracks: [track(3)] });
    expect(end.queue).toHaveLength(500);
    expect(end.queue.at(-1)?.title).toBe("曲3");
    expect(end.queueIndex).toBe(9);
    expect(() => mutateQueue({ ...state, source: "library" }, { type: "queue-add", tracks: [track(3)] })).toThrow();
  });
  it("削除でキューが空になったらラジオを終える", () => {
    expect(mutateQueue({ queue: [track(0)], queueIndex: 0, source: "radio" }, { type: "queue-remove", index: 0 }))
      .toMatchObject({ queue: [], source: "mix" });
  });
  it("流し終えた曲が足りなければ、足す曲の後ろを切る", () => {
    const queue = Array.from({ length: 495 }, (_, index) => ({ ...track(0), id: `yt:dummy-${index}`, title: String(index) }));
    const next = appendRadioTracks({ queue, queueIndex: 2, source: "radio" }, Array.from({ length: 10 }, () => track(1)));
    expect(next.queue).toHaveLength(500);
    expect(next.queueIndex).toBe(0);
    expect(next.queue[0].title).toBe("2");
    expect(next.queue.filter(item => item.title === "曲1")).toHaveLength(7);
  });
});
