import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { fetchGenreCatalog, generateGenreSource } from "../scripts/fetch-musicbrainz-genres.mjs";

describe("MusicBrainz genre generation", () => {
  it("retries 503 and network failures with exponential spacing and the same User-Agent", async () => {
    const unavailable = new Response("busy", { status: 503 });
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(unavailable)
      .mockRejectedValueOnce(new TypeError("Network failure"))
      .mockResolvedValueOnce(new Response("house\ntechno\n"));
    const sleep = vi.fn(async () => {});
    await expect(fetchGenreCatalog({ fetchImpl, sleep })).resolves.toBe("house\ntechno\n");
    expect(sleep.mock.calls).toEqual([[1100], [2200]]);
    expect(unavailable.body.locked).toBe(false);
    expect(unavailable.bodyUsed).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    for (const [url, options] of fetchImpl.mock.calls) {
      expect(url).toBe("https://musicbrainz.org/ws/2/genre/all?fmt=txt");
      expect(options.headers).toEqual({
        "User-Agent": "TagVocabularyBuilder/1.0 (https://github.com/tik-choco/tc-jukebox)",
        Accept: "text/plain",
      });
      expect(options.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it.each([
    ["5", 5000],
    ["Wed, 21 Oct 2015 07:28:05 GMT", 5000],
    ["invalid", 1100],
    ["-1", 1100],
  ])("respects 429 Retry-After %s and the minimum request interval", async (retryAfter, wait) => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 429, headers: { "Retry-After": retryAfter } }))
      .mockResolvedValueOnce(new Response("house"));
    const sleep = vi.fn(async () => {});
    await expect(fetchGenreCatalog({ fetchImpl, sleep, now: () => Date.parse("2015-10-21T07:28:00Z") }))
      .resolves.toBe("house");
    expect(sleep.mock.calls).toEqual([[wait]]);
  });

  it.each([503, "network"])("stops after three failed attempts for %s", async (failure) => {
    const fetchImpl = vi.fn(async () => {
      if (failure === "network") throw new TypeError("Network failure");
      return new Response("busy", { status: failure });
    });
    const sleep = vi.fn(async () => {});
    await expect(fetchGenreCatalog({ fetchImpl, sleep })).rejects.toThrow(
      failure === "network" ? "Network failure" : "MusicBrainz returned 503",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[1100], [2200]]);
  });

  it("rejects permanent HTTP failures without retrying", async () => {
    const fetchImpl = vi.fn(async () => new Response("missing", { status: 404 }));
    const sleep = vi.fn(async () => {});
    await expect(fetchGenreCatalog({ fetchImpl, sleep })).rejects.toThrow("MusicBrainz returned 404");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("stops when Retry-After exceeds Node's timer limit", async () => {
    const fetchImpl = vi.fn(async () => new Response("busy", {
      status: 429, headers: { "Retry-After": "2147483647" },
    }));
    const sleep = vi.fn(async () => {});
    await expect(fetchGenreCatalog({ fetchImpl, sleep }))
      .rejects.toThrow("MusicBrainz Retry-After exceeds the supported delay");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries a transient response even when cancelling its broken body fails", async () => {
    const cancel = vi.fn(async () => { throw new TypeError("Broken response body"); });
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, headers: new Headers(), body: { cancel } })
      .mockResolvedValueOnce(new Response("house"));
    const sleep = vi.fn(async () => {});
    await expect(fetchGenreCatalog({ fetchImpl, sleep })).resolves.toBe("house");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls).toEqual([[1100]]);
  });

  it("regenerates the committed genre artifact from an offline catalog with checkout line endings normalized", async () => {
    const committed = await readFile(new URL("../src/core/tag-vocabulary-musicbrainz.ts", import.meta.url), "utf8");
    const genres = JSON.parse(committed.match(/export const MUSICBRAINZ_GENRES = ([\s\S]*) as const;/)[1]);
    const catalog = genres.map(({ name }) => name).join("\n");
    const fetchImpl = vi.fn(async () => new Response(catalog));
    const generated = generateGenreSource(await fetchGenreCatalog({ fetchImpl }));
    expect(generated.source).toBe(committed.replaceAll("\r\n", "\n"));
    expect(generated.selected).toBe(genres.length);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects incomplete and HTML catalogs before generating an artifact", () => {
    expect(() => generateGenreSource("house\ntechno")).toThrow("Unexpected MusicBrainz genre catalog");
    const names = Array.from({ length: 100 }, (_, i) => `genre${i}`);
    expect(() => generateGenreSource([...names, "<html>"].join("\n")))
      .toThrow("Unexpected MusicBrainz genre catalog");
  });
});
