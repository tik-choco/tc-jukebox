import { readFileSync } from "node:fs";
import { initSync, set_log_level } from "@tik-choco/mistlib";
import { MistNode } from "@tik-choco/mistlib-web";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RELAY_LIST_URL, resolveRelaySignaling } from "../src/offscreen/relays";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mistlib WASM のリレー接続", () => {
  beforeAll(() => {
    const wasm = new URL("mistlib_wasm_bg.wasm", import.meta.resolve("@tik-choco/mistlib"));
    initSync({ module: readFileSync(wasm) });
    set_log_level("error");
  });

  it.each([
    { localAvailable: true, description: "ループバックが開通したら公開リレーを開かない" },
    { localAvailable: false, description: "ループバックが全て失敗したら公開リレーを開く" },
  ])("$description", async ({ localAvailable }) => {
    vi.useFakeTimers();
    const localhost = "ws://localhost:7777";
    const loopbackIp = "ws://127.0.0.1:7777";
    const remote = "wss://relay.example.test";
    const attempts = [];
    vi.stubGlobal("WebSocket", class {
      readyState = 0;
      onopen;
      onerror;

      constructor(url) {
        attempts.push(url);
        void Promise.resolve().then(() => {
          if (url === remote || (url === localhost && localAvailable)) {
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
    const fetchRelays = vi.fn().mockResolvedValue(Response.json([remote, localhost, loopbackIp]));
    vi.stubGlobal("fetch", fetchRelays);
    const signaling = await resolveRelaySignaling();
    const node = new MistNode("jukebox-loopback-test", { signaling });
    await node.init();
    try {
      await node.joinRoomAsync("loopback-test");
      expect(attempts).toEqual(localAvailable ? [localhost, loopbackIp] : [localhost, loopbackIp, remote]);
      expect(fetchRelays).toHaveBeenCalledExactlyOnceWith(RELAY_LIST_URL, expect.anything());
    } finally {
      node.leaveAllRooms();
    }
  });
});
