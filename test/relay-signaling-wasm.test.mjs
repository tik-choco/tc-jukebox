import { readFileSync } from "node:fs";
import { initSync, set_log_level } from "@tik-choco/mistlib";
import { MistNode } from "@tik-choco/mistlib-web";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JUKEBOX_ROOM_ID } from "../src/core/constants";
import { FALLBACK_RELAYS, RELAY_LIST_URL, resolveRelaySignaling } from "../src/offscreen/relays";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mistlib WASM のリレー接続", () => {
  const localhost = "ws://localhost:7777";
  const loopbackIp = "ws://127.0.0.1:7777";
  const remote = "wss://relay.example.test";
  const relayList = [remote, localhost, loopbackIp];

  beforeAll(() => {
    const wasm = new URL("mistlib_wasm_bg.wasm", import.meta.resolve("@tik-choco/mistlib"));
    initSync({ module: readFileSync(wasm) });
    set_log_level("error");
  });

  it.each([
    {
      description: "ループバックが開通したら公開リレーを開かない",
      relays: relayList, openRelays: [localhost, remote], expectedAttempts: [localhost, loopbackIp],
    },
    {
      description: "ループバックが全て失敗したら公開リレーを開く",
      relays: relayList, openRelays: [remote], expectedAttempts: [localhost, loopbackIp, remote],
    },
    {
      description: "リレー一覧の取得に失敗しても内蔵リレーで GLOBAL に参加する",
      relays: undefined, openRelays: [FALLBACK_RELAYS[0]], expectedAttempts: FALLBACK_RELAYS,
    },
  ])("$description", async ({ relays, openRelays, expectedAttempts }) => {
    vi.useFakeTimers();
    const attempts = [];
    vi.stubGlobal("WebSocket", class {
      readyState = 0;
      onopen;
      onerror;

      constructor(url) {
        attempts.push(url);
        void Promise.resolve().then(() => {
          if (openRelays.includes(url)) {
            this.readyState = 1;
            this.onopen?.(new Event("open"));
          } else {
            this.readyState = 3;
            this.onerror?.(new Event("error"));
          }
        });
      }

      send() {}
      close() { this.readyState = 3; }
    });
    const fetchRelays = vi.fn();
    if (relays) fetchRelays.mockResolvedValue(Response.json(relays));
    else fetchRelays.mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchRelays);
    const signaling = await resolveRelaySignaling();
    expect(signaling.mode).toBe("nostr_auto");
    const node = new MistNode("jukebox-loopback-test", { signaling });
    await node.init();
    try {
      await node.joinRoomAsync(JUKEBOX_ROOM_ID);
      expect(node.isRoomJoined(JUKEBOX_ROOM_ID)).toBe(true);
      expect(attempts).toEqual(expectedAttempts);
      expect(fetchRelays).toHaveBeenCalledExactlyOnceWith(RELAY_LIST_URL, expect.anything());
    } finally {
      node.leaveAllRooms();
    }
  });
});
