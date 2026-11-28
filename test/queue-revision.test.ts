import { beforeEach, expect, it, vi } from "vitest";
import { createPlayerController, type PlayerData } from "../src/background/player";
import type { QueueRequest } from "../src/shared/messages";
import { defaultSettings } from "../src/shared/storage";

let data: PlayerData;
let player: ReturnType<typeof createPlayerController>;
const save = vi.fn();

beforeEach(() => {
  data = { library: [], recommendations: [], settings: { ...defaultSettings }, player: {
    queue: [0, 1, 2].map(index => ({ id: `yt:dummyVid00${index}`, title: `曲${index}`, artist: "ダミー", tags: [] })),
    queueIndex: -1, source: "mix",
  } };
  save.mockReset().mockImplementation(async patch => Object.assign(data, patch));
  player = createPlayerController({ getData: async () => structuredClone(data), save, changed: vi.fn() });
});

it.each<Exclude<QueueRequest, { type: "queue-add" | "queue-state" }>>([
  { type: "queue-remove", index: 1 },
  { type: "queue-move", from: 1, to: 0 },
  { type: "queue-select", index: 1 },
  { type: "queue-clear" },
])("rejects a stale $type after another screen deletes the first occurrence", async request => {
  const { revision } = await player.queue({ type: "queue-state" });
  await player.queue({ type: "queue-remove", index: 0, revision });
  const command = vi.spyOn(player, "command");
  save.mockClear();
  await expect(player.queue({ ...request, revision })).rejects.toThrow();
  expect(data.player.queue.map(track => track.title)).toEqual(["曲1", "曲2"]);
  expect(data.player.queueIndex).toBe(-1);
  expect(save).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

it("accepts a move only after the stale screen fetches the current revision", async () => {
  const original = await player.queue({ type: "queue-state" });
  await player.queue({ type: "queue-remove", index: 0, revision: original.revision });
  const fresh = await player.queue({ type: "queue-state" });
  expect(fresh.revision).not.toBe(original.revision);
  await player.queue({ type: "queue-move", from: 0, to: 1, revision: fresh.revision });
  expect(data.player.queue.map(track => track.title)).toEqual(["曲2", "曲1"]);
});

it("invalidates revisions even when an edit exchanges identical duplicate tracks", async () => {
  data.player.queue = [data.player.queue[0], { ...data.player.queue[0] }];
  const { revision } = await player.queue({ type: "queue-state" });
  await player.queue({ type: "queue-move", from: 0, to: 1, revision });
  await expect(player.queue({ type: "queue-remove", index: 0, revision })).rejects.toThrow();
  expect(data.player.queue).toHaveLength(2);
});

it("invalidates old requests across controller restarts and external queue replacement", async () => {
  const { revision } = await player.queue({ type: "queue-state" });
  const restored = createPlayerController({ getData: async () => structuredClone(data), save, changed: vi.fn() });
  await expect(restored.queue({ type: "queue-remove", index: 0, revision })).rejects.toThrow();
  data.player.queue.reverse();
  await expect(player.queue({ type: "queue-remove", index: 0, revision })).rejects.toThrow();
  expect(data.player.queue).toHaveLength(3);
});

it("rejects position commands with a missing or malformed revision", async () => {
  await expect(player.queue({ type: "queue-remove", index: 0 })).rejects.toThrow();
  await expect(player.queue({ type: "queue-remove", index: 0, revision: 0 as unknown as string })).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
});
