import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoomEventHandler } from "@tik-choco/mistseed";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@tik-choco/mistlib-web");
  vi.resetModules();
});

describe("公開版 mistseed の offscreen 契約", () => {
  it("GLOBAL と AI の購読を隔離し、最後のリース解放まで参加を維持する", async () => {
    vi.resetModules();
    let dispatch: (type: number, from: string, payload: unknown, room: string) => void = () => {};
    const joinRoomAsync = vi.fn(async (_room: string) => {});
    const leaveRoom = vi.fn();
    const onEvent = vi.fn((handler: typeof dispatch) => { dispatch = handler; });
    vi.doMock("@tik-choco/mistlib-web", () => ({
      MistNode: class {
        initialized = false;
        async init() { this.initialized = true; }
        setConfig() {}
        isRoomJoined() { return false; }
        joinRoomAsync = joinRoomAsync;
        leaveRoom = leaveRoom;
        onEvent = onEvent;
      },
    }));
    const seed = await import("@tik-choco/mistseed/node");
    seed.configureNode({ app: "tc-jukebox", nodeIdKey: "dummy-session-key" });
    await seed.ensureNode();
    const global = vi.fn<RoomEventHandler>();
    const ai = vi.fn<RoomEventHandler>();
    const unsubscribeGlobal = seed.subscribeRoom("tc-jukebox", global);
    const unsubscribeAi = seed.subscribeRoom("dummy-ai-room", ai);
    expect(onEvent).toHaveBeenCalledTimes(1);
    dispatch(0, "dummy-peer", "dummy-ai-message", "dummy-ai-room");
    expect(ai).toHaveBeenCalledExactlyOnceWith(0, "dummy-peer", "dummy-ai-message");
    expect(global).not.toHaveBeenCalled();
    dispatch(0, "dummy-peer", "unattributed-data", "");
    expect(ai).toHaveBeenCalledTimes(1);
    dispatch(5, "dummy-peer", null, "tc-jukebox");
    expect(global).toHaveBeenCalledExactlyOnceWith(5, "dummy-peer", null);
    expect(ai).toHaveBeenCalledTimes(1);
    const first = seed.acquireRoom("tc-jukebox");
    const second = seed.acquireRoom("tc-jukebox");
    await first.ready;
    expect(joinRoomAsync).toHaveBeenCalledExactlyOnceWith("tc-jukebox");
    first.release();
    expect(leaveRoom).not.toHaveBeenCalled();
    second.release();
    second.release();
    expect(leaveRoom).toHaveBeenCalledExactlyOnceWith("tc-jukebox");
    unsubscribeGlobal();
    unsubscribeAi();
    dispatch(0, "dummy-peer", "after-unsubscribe", "tc-jukebox");
    expect(global).toHaveBeenCalledTimes(1);
  });

  it("DID 秘密鍵を localStorage に保持し、共有ストレージへ書き込まない", async () => {
    vi.resetModules();
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); } };
    vi.stubGlobal("localStorage", storage);
    const storageAdd = vi.fn(() => { throw new Error("private identity must stay local"); });
    vi.doMock("@tik-choco/mistlib-web", () => ({ storage_add: storageAdd }));
    const { ensureSharedDidIdentity } = await import("@tik-choco/mistseed/identity");
    const first = await ensureSharedDidIdentity({ app: "tc-jukebox" });
    const second = await ensureSharedDidIdentity({ app: "tc-jukebox" });
    expect(first.did.startsWith("did:key:")).toBe(true);
    expect(second).toEqual(first);
    expect(values.has("tc-jukebox-did-identity-v1")).toBe(true);
    expect(storageAdd).not.toHaveBeenCalled();
  });
});
