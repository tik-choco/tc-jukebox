import { describe, expect, it, vi } from "vitest";
import { verifyAiName } from "../src/background/ai-name";
import type { LibraryEntry } from "../src/core/types";
import { createMetadataDeps, MetadataError, parseVideoTitleDetails } from "../src/shared/metadata";

const proposal = { artist: "Dummy Artist", title: "Dummy Song" };

function entry(overrides: Partial<LibraryEntry["track"]> = {}): LibraryEntry {
  return {
    track: { id: "dummy-track", artist: "Dummy Artist Official Channel", title: "Dummy Song (Official Video)", tags: [], ...overrides },
    liked: false, disliked: false, plays: 0, skips: 0, addedAt: 1, shared: false, aiTitleFallback: true,
  };
}

function metadata(song: Record<string, unknown> = {}) {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [{
    trackName: proposal.title, artistName: proposal.artist, ...song,
  }] }));
  return { fetchImpl, deps: createMetadataDeps({ fetchImpl }) };
}

describe("AI name verification", () => {
  it("skips names for entries without a fallback and empty normalized proposals", async () => {
    const { fetchImpl, deps } = metadata();
    await expect(verifyAiName({ ...entry(), aiTitleFallback: undefined }, proposal, deps)).resolves.toBeUndefined();
    await expect(verifyAiName(entry(), { ...proposal, title: "   " }, deps)).resolves.toBeUndefined();
    await expect(verifyAiName(entry(), { ...proposal, artist: "   " }, deps)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects an unrelated real catalog proposal before querying iTunes", async () => {
    const { fetchImpl, deps } = metadata();
    const unrelated = entry({ artist: "Unrelated Channel", title: "Unrelated video content" });
    await expect(verifyAiName(unrelated, proposal, deps)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("requires the proposed title in the source even when the artist matches", async () => {
    const { fetchImpl, deps } = metadata();
    await expect(verifyAiName(entry({ title: "Another Video" }), proposal, deps)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("requires the artist in the title or channel even when the title matches", async () => {
    const { fetchImpl, deps } = metadata();
    await expect(verifyAiName(entry({ artist: "Unrelated Channel" }), proposal, deps)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("accepts a trusted match with normalized title and channel correspondence", async () => {
    const { deps } = metadata();
    const source = entry({ artist: "ＤＵＭＭＹ_ＡＲＴＩＳＴ Official", title: "ＤＵＭＭＹ　ＳＯＮＧ [Official Video]" });
    await expect(verifyAiName(source, proposal, deps)).resolves.toEqual(proposal);
  });

  it("accepts the artist in the source title and an explicitly preserved raw source", async () => {
    const { deps } = metadata();
    await expect(verifyAiName(entry({ artist: "Unrelated Channel", title: "Parsed Title" }), proposal, deps, {
      title: "Dummy Artist performs Dummy Song", channel: "Unrelated Channel",
    })).resolves.toEqual(proposal);
  });

  it("uses the raw channel when title parsing removes part of the proposed artist", async () => {
    const source = { title: "Dummy Song (Official Video)", channel: "Dummy Official" };
    const parsed = parseVideoTitleDetails(source.title, source.channel);
    expect(parsed).toMatchObject({ artist: "Dummy", title: "Dummy Song", aiTitleFallback: true });
    const sourceEntry = { ...entry(), track: { ...entry().track, ...parsed } };
    const rawProposal = { artist: "Dummy Official", title: "Dummy Song" };
    const { deps } = metadata({ artistName: rawProposal.artist });
    await expect(verifyAiName(sourceEntry, rawProposal, deps)).resolves.toBeUndefined();
    await expect(verifyAiName(sourceEntry, rawProposal, deps, source)).resolves.toEqual(rawProposal);
  });

  it("rejects catalog results lacking the existing trusted artist and title match", async () => {
    const { deps } = metadata({ artistName: "Another Artist" });
    await expect(verifyAiName(entry(), proposal, deps)).resolves.toBeUndefined();
  });

  it.each([180, 220])("accepts a known duration difference of exactly 20 seconds (%i)", async (durationSec) => {
    const { deps } = metadata({ trackTimeMillis: 200_000 });
    await expect(verifyAiName(entry({ durationSec }), proposal, deps)).resolves.toEqual(proposal);
  });

  it.each([179, 221])("rejects a known duration difference greater than 20 seconds (%i)", async (durationSec) => {
    const { deps } = metadata({ trackTimeMillis: 200_000 });
    await expect(verifyAiName(entry({ durationSec }), proposal, deps)).resolves.toBeUndefined();
  });

  it("accepts a match when either duration is unknown", async () => {
    const known = metadata({ trackTimeMillis: 200_000 });
    await expect(verifyAiName(entry(), proposal, known.deps)).resolves.toEqual(proposal);
    const unknown = metadata();
    await expect(verifyAiName(entry({ durationSec: 200 }), proposal, unknown.deps)).resolves.toEqual(proposal);
  });

  it("propagates transient iTunes failures so the caller can retry verification", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));
    await expect(verifyAiName(entry(), proposal, createMetadataDeps({ fetchImpl }))).rejects.toBeInstanceOf(MetadataError);
  });
});

describe("AI name correspondence uses whole words", () => {
  it("rejects short substrings such as a one-letter artist inside an unrelated channel", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [{ trackName: "One", artistName: "U2" }] }));
    const deps = createMetadataDeps({ fetchImpl });
    const source = entry({ artist: "Unrelated Channel", title: "Someone talking about nothing" });
    await expect(verifyAiName(source, { artist: "U", title: "One" }, deps)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects an iTunes canonical name that no longer corresponds to the source", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [{ trackName: "Dummy Song", artistName: "Dummy Artist Tribute Band" }] }));
    const deps = createMetadataDeps({ fetchImpl });
    await expect(verifyAiName(entry(), proposal, deps)).resolves.toBeUndefined();
  });

  it("matches whole-word phrases and CJK names of two or more characters", async () => {
    const { containsPhrase } = await import("../src/background/ai-name");
    expect(containsPhrase("Dummy Artist - Dummy Song [MV]", "dummy song")).toBe(true);
    expect(containsPhrase("Unrelated Channel", "u")).toBe(false);
    expect(containsPhrase("ダミー歌手「ダミーの歌」", "ダミーの歌")).toBe(true);
    expect(containsPhrase("ダミー歌手「ダミーの歌」", "歌")).toBe(false);
  });
});
