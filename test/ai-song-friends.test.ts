import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FriendNetwork } from "../src/offscreen/friend-network";
import type { SongSharingHooks } from "../src/offscreen/ai-song-sharing";

const mocks = vi.hoisted(() => ({ ensureNode: vi.fn(), networkEnabled: vi.fn(), storageAdd: vi.fn(), storageGet: vi.fn() }));
vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: mocks.storageAdd, storage_get: mocks.storageGet }));
vi.mock("@tik-choco/mistseed", () => ({ ensureNode: mocks.ensureNode, networkEnabled: mocks.networkEnabled }));
import { configureSongSharing } from "../src/offscreen/ai-song-friends";

const bytes = new Uint8Array([3, 1, 4]);
const unavailable = expect.objectContaining({ code: "errAiSongShareStorageUnavailable" });
let current: boolean;

function hooks(): SongSharingHooks {
  let configured: SongSharingHooks | undefined;
  const network = { setSongSharing: (value: SongSharingHooks) => { configured = value; } } as unknown as FriendNetwork;
  configureSongSharing(network, () => current, { getItem: () => null, setItem: () => {} });
  return configured!;
}

beforeEach(() => {
  vi.resetAllMocks();
  current = true;
  mocks.networkEnabled.mockReturnValue(true);
  mocks.ensureNode.mockResolvedValue({});
  mocks.storageAdd.mockResolvedValue("dummy-cid");
  mocks.storageGet.mockResolvedValue(bytes);
});

describe("AI song storage", () => {
  it("stores under tc-shared and retrieves by CID only after the node is ready", async () => {
    let ready = () => {};
    mocks.ensureNode.mockImplementationOnce(() => new Promise<void>(resolve => { ready = resolve; }));
    const song = hooks();
    const stored = song.store(bytes);
    await Promise.resolve();
    expect(mocks.storageAdd).not.toHaveBeenCalled();
    ready();
    expect(await stored).toBe("dummy-cid");
    expect(mocks.storageAdd).toHaveBeenCalledExactlyOnceWith("tc-shared", bytes);
    mocks.ensureNode.mockImplementationOnce(() => new Promise<void>(resolve => { ready = resolve; }));
    const retrieved = song.retrieve("dummy-cid");
    await Promise.resolve();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    ready();
    expect(await retrieved).toBe(bytes);
    expect(mocks.storageGet).toHaveBeenCalledExactlyOnceWith("dummy-cid");
  });

  it("retries node preparation after a failure", async () => {
    const song = hooks();
    mocks.ensureNode.mockRejectedValueOnce(new Error("dummy-init"));
    await expect(song.store(bytes)).rejects.toEqual(unavailable);
    mocks.ensureNode.mockRejectedValueOnce(new Error("dummy-init"));
    expect(await song.retrieve("dummy-cid")).toBeNull();
    expect(mocks.storageAdd).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expect(await song.store(bytes)).toBe("dummy-cid");
    expect(await song.retrieve("dummy-cid")).toBe(bytes);
  });

  it("does not start the node or touch storage while networking is disabled", async () => {
    const song = hooks();
    mocks.networkEnabled.mockReturnValue(false);
    await expect(song.store(bytes)).rejects.toEqual(unavailable);
    expect(await song.retrieve("dummy-cid")).toBeNull();
    expect(mocks.ensureNode).not.toHaveBeenCalled();
    expect(mocks.storageAdd).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
  });

  it.each([
    ["the session ends", () => { current = false; }],
    ["networking is disabled", () => { mocks.networkEnabled.mockReturnValue(false); }],
  ])("stops when %s while waiting for the node", async (_name, stop) => {
    const song = hooks();
    mocks.ensureNode.mockImplementation(async () => { stop(); });
    await expect(song.store(bytes)).rejects.toEqual(unavailable);
    current = true;
    mocks.networkEnabled.mockReturnValue(true);
    expect(await song.retrieve("dummy-cid")).toBeNull();
    expect(mocks.storageAdd).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
  });

  it("turns a failed or missing read into null so fragments can take over", async () => {
    const song = hooks();
    mocks.storageGet.mockRejectedValueOnce(new Error("not found"));
    expect(await song.retrieve("dummy-cid")).toBeNull();
    mocks.storageGet.mockResolvedValueOnce(undefined);
    expect(await song.retrieve("dummy-cid")).toBeNull();
    expect(await song.retrieve("dummy-cid")).toBe(bytes);
  });

  it("passes a write failure through", async () => {
    const failure = new Error("dummy-quota");
    mocks.storageAdd.mockRejectedValueOnce(failure);
    await expect(hooks().store(bytes)).rejects.toBe(failure);
  });

  it("honours an abort before the wait, during the wait and during the read", async () => {
    const song = hooks();
    expect(await song.retrieve("dummy-cid", AbortSignal.abort())).toBeNull();
    expect(mocks.ensureNode).not.toHaveBeenCalled();
    const waiting = new AbortController();
    mocks.ensureNode.mockImplementationOnce(async () => { waiting.abort(); });
    expect(await song.retrieve("dummy-cid", waiting.signal)).toBeNull();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    const reading = new AbortController();
    mocks.storageGet.mockImplementationOnce(async () => { reading.abort(); return bytes; });
    expect(await song.retrieve("dummy-cid", reading.signal)).toBeNull();
    mocks.storageGet.mockImplementationOnce(async () => { current = false; return bytes; });
    expect(await song.retrieve("dummy-cid")).toBeNull();
  });
});
