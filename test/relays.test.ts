import { afterEach, describe, expect, it, vi } from "vitest";
import { FALLBACK_RELAYS, filterRelays, RELAY_LIST_URL, resolveRelays } from "../src/offscreen/relays";

afterEach(() => {
  vi.useRealTimers();
});

describe("filterRelays", () => {
  it("配列以外の入力は空配列を返す", () => {
    expect(filterRelays(null)).toEqual([]);
    expect(filterRelays(undefined)).toEqual([]);
    expect(filterRelays("wss://relay.example.com")).toEqual([]);
    expect(filterRelays(123)).toEqual([]);
    expect(filterRelays({ relays: ["wss://relay.example.com"] })).toEqual([]);
  });

  it("ws:// や不正値・非文字列を除外し wss:// のみを残す", () => {
    const input = [
      "ws://localhost:7447",
      "http://example.com",
      "https://example.com",
      "not-a-url",
      "",
      123,
      null,
      {},
      "wss://nostr.fediverse.jp",
      "wss://relay.primal.net/ws",
    ];
    expect(filterRelays(input)).toEqual([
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
});

describe("resolveRelays", () => {
  it("正常取得時は wss:// のみに絞って返す", async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify([
        "ws://localhost:7447",
        "wss://nostr.fediverse.jp",
        "wss://relay.primal.net",
      ]), { status: 200 }),
    );
    const result = await resolveRelays(fakeFetch);
    expect(result).toEqual([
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
      new Response(JSON.stringify(["ws://localhost:7447"]), { status: 200 }),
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
