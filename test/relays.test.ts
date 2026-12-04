import { afterEach, describe, expect, it, vi } from "vitest";
import { FALLBACK_RELAYS, filterRelays, RELAY_LIST_URL, resolveRelays, resolveRelaySignaling } from "../src/offscreen/relays";

afterEach(() => {
  vi.useRealTimers();
});

it("fetch 失敗時は nostr_auto に内蔵リレーを渡す", async () => {
  const fakeFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("network error"));
  const signaling = await resolveRelaySignaling(fakeFetch);
  expect(signaling.mode).toBe("nostr_auto");
  const { relays } = signaling.nostr;
  expect(relays.length).toBeGreaterThan(0);
  expect(relays).toEqual(FALLBACK_RELAYS);
  expect(filterRelays(relays)).toEqual(relays);
});

describe("filterRelays", () => {
  it("配列以外の入力は空配列を返す", () => {
    expect(filterRelays(null)).toEqual([]);
    expect(filterRelays(undefined)).toEqual([]);
    expect(filterRelays("wss://relay.example.com")).toEqual([]);
    expect(filterRelays(123)).toEqual([]);
    expect(filterRelays({ relays: ["wss://relay.example.com"] })).toEqual([]);
  });

  it("wss:// とループバック ws:// のみを残し、リモート ws://・[::1]・不正値・非文字列を除外する", () => {
    const input = [
      "ws://localhost:7447",
      "ws://127.0.0.1:7777",
      "ws://example.com",
      "ws://localhost.example.com",
      "ws://[::1]:7447",
      "http://example.com",
      "https://example.com",
      "not-a-url",
      "wss://user:password@relay.example",
      "wss://relay.example/#fragment",
      "wss://relay.example/#",
      "",
      123,
      null,
      {},
      "wss://nostr.fediverse.jp",
      "wss://relay.primal.net/ws",
    ];
    expect(filterRelays(input)).toEqual([
      "ws://localhost:7447",
      "ws://127.0.0.1:7777",
      "wss://nostr.fediverse.jp",
      "wss://relay.primal.net/ws",
    ]);
  });

  it("重複および末尾スラッシュ違いを除外する", () => {
    const input = [
      "wss://nostr.fediverse.jp",
      "wss://nostr.fediverse.jp/",
      "wss://nostr.fediverse.jp",
      "wss://relay.example.com/ws/",
      "wss://relay.example.com/ws",
    ];
    expect(filterRelays(input)).toEqual([
      "wss://nostr.fediverse.jp",
      "wss://relay.example.com/ws/",
    ]);
  });

  it("最大 16 件までに制限する", () => {
    const input = Array.from({ length: 20 }, (_, i) => `wss://relay-${i}.example.com`);
    const result = filterRelays(input);
    expect(result).toHaveLength(16);
    expect(result[0]).toBe("wss://relay-0.example.com");
    expect(result[15]).toBe("wss://relay-15.example.com");
  });

  it("一覧の後ろにあるループバックも 16 件の上限内に残す", () => {
    const publicRelays = Array.from({ length: 16 }, (_, i) => `wss://relay-${i}.example.com`);
    const loopback = "ws://localhost:7777";
    expect(filterRelays([...publicRelays, loopback])).toEqual([loopback, ...publicRelays.slice(0, 15)]);
  });
});

describe("resolveRelays", () => {
  it("正常取得時は wss:// とループバック ws:// に絞って返す", async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify([
        "ws://localhost:7447",
        "ws://example.com:7447",
        "wss://nostr.fediverse.jp",
        "wss://relay.primal.net",
      ]), { status: 200 }),
    );
    const result = await resolveRelays(fakeFetch);
    expect(result).toEqual([
      "ws://localhost:7447",
      "wss://nostr.fediverse.jp",
      "wss://relay.primal.net",
    ]);
    expect(fakeFetch).toHaveBeenCalledWith(
      RELAY_LIST_URL,
      expect.objectContaining({
        cache: "no-store",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("fetch 失敗時は FALLBACK_RELAYS のコピーを返す", async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("network error"));
    const result = await resolveRelays(fakeFetch);
    expect(result).toEqual(FALLBACK_RELAYS);
    expect(result).not.toBe(FALLBACK_RELAYS);
  });

  it("非 ok レスポンス時は FALLBACK_RELAYS のコピーを返す", async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("error", { status: 503 }),
    );
    const result = await resolveRelays(fakeFetch);
    expect(result).toEqual(FALLBACK_RELAYS);
    expect(result).not.toBe(FALLBACK_RELAYS);
  });

  it("不正 JSON 時は FALLBACK_RELAYS のコピーを返す", async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("not json", { status: 200 }),
    );
    const result = await resolveRelays(fakeFetch);
    expect(result).toEqual(FALLBACK_RELAYS);
    expect(result).not.toBe(FALLBACK_RELAYS);
  });

  it("フィルタ後 0 件のときは FALLBACK_RELAYS のコピーを返す", async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(["ws://example.com:7447"]), { status: 200 }),
    );
    const result = await resolveRelays(fakeFetch);
    expect(result).toEqual(FALLBACK_RELAYS);
    expect(result).not.toBe(FALLBACK_RELAYS);
  });

  it("タイムアウト時は abort signal で中断し FALLBACK_RELAYS のコピーを返す", async () => {
    vi.useFakeTimers();
    const fakeFetch = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("The operation was aborted", "AbortError"));
      });
    }));

    const promise = resolveRelays(fakeFetch, 100);
    await vi.advanceTimersByTimeAsync(100);
    const result = await promise;
    expect(result).toEqual(FALLBACK_RELAYS);
    expect(result).not.toBe(FALLBACK_RELAYS);
  });
});
