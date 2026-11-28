import { describe, expect, it, vi } from "vitest";
import type { Track } from "../src/core/types";
import type { PlayerState } from "../src/shared/storage";
import { limitQueue, mutateQueue, shuffleQueue } from "../src/background/player-queue";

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
