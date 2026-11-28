import { expect, it, vi } from "vitest";
import { createLyricsFetcher } from "../src/shared/lyrics-fetch";

const metadata = { title: "Dummy", artist: "Dummy artist", album: "", duration: 120 };
const lyrics = { trackName: metadata.title, artistName: metadata.artist, duration: 120, plainLyrics: "Dummy あ" };

function fixture(chunks: Uint8Array[], contentLength?: string) {
  let index = 0;
  const cancel = vi.fn();
  const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (index < chunks.length) controller.enqueue(chunks[index++]);
    else controller.close();
  });
  const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
  const response = new Response(body, { headers: contentLength === undefined ? {} : { "Content-Length": contentLength } });
  const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => response);
  const fetchLyrics = createLyricsFetcher({ fetchImpl, version: "1", allowed: async () => true });
  return { cancel, pull, fetchImpl, response, run: () => fetchLyrics(metadata, new AbortController().signal) };
}

it("rejects an oversized Content-Length before reading and cancels the response", async () => {
  const f = fixture([new Uint8Array([123])], "2000001");
  f.cancel.mockImplementation(() => new Promise<void>(() => {}));
  await expect(f.run()).rejects.toThrow("lyrics response too large");
  expect(f.pull).not.toHaveBeenCalled();
  expect(f.cancel).toHaveBeenCalledOnce();
  expect(f.fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

it.each([undefined, "1"])("stops at the byte limit with absent or understated Content-Length (%s)", async contentLength => {
  const f = fixture([new Uint8Array(1_000_000), new Uint8Array(1_000_001), new Uint8Array([123])], contentLength);
  f.cancel.mockImplementation(() => new Promise<void>(() => {}));
  await expect(f.run()).rejects.toThrow("lyrics response too large");
  expect(f.pull).toHaveBeenCalledTimes(2);
  expect(f.cancel).toHaveBeenCalledOnce();
  expect(f.fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(f.response.body?.locked).toBe(false);
});

it("accepts exactly the byte limit and decodes UTF-8 across chunk boundaries", async () => {
  const encoded = new TextEncoder().encode(JSON.stringify(lyrics));
  const padded = new Uint8Array(2_000_000).fill(32);
  padded.set(encoded);
  const split = encoded.indexOf(0xe3) + 1;
  const f = fixture([padded.slice(0, split), padded.slice(split)], "2000000");
  await expect(f.run()).resolves.toEqual({ plainLyrics: lyrics.plainLyrics, syncedLyrics: undefined });
  expect(f.cancel).not.toHaveBeenCalled();
});

it("counts UTF-8 bytes before decoding", async () => {
  const f = fixture([new TextEncoder().encode("あ".repeat(666_667))]);
  await expect(f.run()).rejects.toThrow("lyrics response too large");
  expect(f.cancel).toHaveBeenCalledOnce();
});
