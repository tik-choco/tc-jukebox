import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalAiSongs } from "../src/offscreen/global-ai-songs";
import type { GlobalAiSong } from "../src/shared/global-ai";
import { MAX_GLOBAL_AI_SONG_BYTES } from "../src/shared/global-ai";
import type { GlobalAiMessage } from "../src/offscreen/global-ai-wire";
import { encodeSongBytes, SONG_FRAGMENT_BYTES } from "../src/offscreen/ai-song-wire";
const audio = Uint8Array.from([73, 68, 51]);
const song: GlobalAiSong = { id: `ai:${"b".repeat(64)}`, partId: "f:secret", title: "曲", mime: "audio/mpeg", bytes: 3, globalShare: true };
function setup(bytes = audio) {
  const sent: { peer: string; message: GlobalAiMessage }[] = [];
  const read = vi.fn(async () => bytes);
  const catalog = vi.fn();
  const reset = vi.fn();
  const host = new GlobalAiSongs((peer, message) => { sent.push({ peer, message }); }, { read, onCatalog: catalog, onReset: reset });
  host.publish("share", [song]); host.startSession(); host.hello("peer");
  const list = () => { host.receive("peer", { t: "gai-list-req" }); return [...sent].reverse().find(value => value.message.t === "gai-list")!.message as Extract<GlobalAiMessage, { t: "gai-list" }>; };
  return { host, sent, read, catalog, reset, list };
}
afterEach(() => vi.useRealTimers());
describe("GLOBAL AI consent and anonymous catalog", () => {
  it("publishes only opted-in own bounded songs, excludes all private metadata", () => {
    const { host, list } = setup();
    const privateSong = { ...song, globalShare: undefined };
    const received = { ...song, source: { did: "did:key:secret", name: "secret", id: song.id } };
    host.publish("share", [privateSong, received, { ...song, bytes: MAX_GLOBAL_AI_SONG_BYTES + 1 }, { ...song, prompt: "secret prompt", model: "secret model", sha256: "secret hash", createdAt: 42 } as GlobalAiSong]);
    const message = list();
    expect(message.songs).toHaveLength(1);
    expect(Object.keys(message.songs[0]).sort()).toEqual(["bytes", "gid", "mime", "title"]);
    const wire = JSON.stringify(message);
    for (const forbidden of ["prompt", "model", "sha256", "ai:", "did:", "secret", "createdAt", "partId", "name"]) expect(wire).not.toContain(forbidden);
  });
  it("rotates IDs on new GLOBAL session and stops revoked delivery immediately", async () => {
    const { host, sent, list, read } = setup();
    const first = list();
    host.startSession(); host.hello("peer");
    const second = list();
    expect(second.songs[0].gid).not.toBe(first.songs[0].gid);
    let resolve!: (bytes: Uint8Array<ArrayBuffer>) => void;
    read.mockImplementation(() => new Promise(done => { resolve = done; }));
    host.receive("peer", { t: "gai-fetch", gid: second.songs[0].gid, offset: 0 });
    host.publish("share", [{ ...song, globalShare: undefined }]);
    expect((sent.at(-1)!.message as typeof second).songs).toEqual([]);
    expect((sent.at(-1)!.message as typeof second).rev).toBeGreaterThan(second.rev);
    resolve(audio); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(sent.some(value => value.message.t === "gai-chunk")).toBe(false);
  });
  it("withdraws catalog when device share is disabled and suppresses duplicate replies", () => {
    const { host, sent, list } = setup();
    const first = list(); list();
    expect(sent.filter(value => value.message.t === "gai-list")).toHaveLength(1);
    host.publish("receive", [song]);
    const last = sent.at(-1)!.message as typeof first;
    expect(last.songs).toEqual([]); expect(last.rev).toBeGreaterThan(first.rev);
    host.receive("peer", { t: "gai-list-req" });
    expect(sent.at(-1)!.message).toBe(last);
  });
  it("keeps in-flight read reservations across withdrawal and limits senders to two", async () => {
    const { host, read, list } = setup();
    const resolves: ((bytes: Uint8Array<ArrayBuffer>) => void)[] = [];
    read.mockImplementation(() => new Promise(resolve => resolves.push(resolve)));
    host.publish("share", [song, { ...song, id: `ai:${"c".repeat(64)}` }, { ...song, id: `ai:${"d".repeat(64)}` }]);
    const offers = list().songs;
    for (const [index, peer] of ["peer", "second", "third"].entries()) {
      host.peerConnected(peer); host.receive(peer, { t: "gai-list-req" });
      host.receive(peer, { t: "gai-fetch", gid: offers[index].gid, offset: 0 });
    }
    expect(read).toHaveBeenCalledTimes(2);
    host.publish("share", []); host.publish("share", [song]);
    host.receive("third", { t: "gai-fetch", gid: list().songs[0].gid, offset: 0 });
    expect(read).toHaveBeenCalledTimes(2);
    for (const resolve of resolves) resolve(audio);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    host.stopSession();
  });
  it("keeps an in-flight send valid across an identical periodic publication", async () => {
    const { host, sent, list, read } = setup();
    const gid = list().songs[0].gid;
    let resolve!: (value: Uint8Array<ArrayBuffer>) => void;
    read.mockImplementation(() => new Promise(done => { resolve = done; }));
    host.receive("peer", { t: "gai-fetch", gid, offset: 0 });
    host.publish("share", [{ ...song }]);
    resolve(audio);
    await vi.waitFor(() => expect(sent.filter(value => value.message.t === "gai-chunk")).toHaveLength(1));
    host.stopSession();
  });
  it("resends a lost final fragment and permits a new transfer after completion", async () => {
    const bytes = new Uint8Array(SONG_FRAGMENT_BYTES + 3); bytes.set(audio);
    const { host, sent, list } = setup(bytes);
    host.publish("share", [{ ...song, bytes: bytes.length }]);
    const gid = list().songs[0].gid;
    host.receive("peer", { t: "gai-fetch", gid, offset: SONG_FRAGMENT_BYTES });
    expect(sent.some(value => value.message.t === "gai-chunk")).toBe(false);
    for (const [index, offset] of [0, SONG_FRAGMENT_BYTES, SONG_FRAGMENT_BYTES, 0].entries()) {
      host.receive("peer", { t: "gai-fetch", gid, offset });
      await vi.waitFor(() => expect(sent.filter(value => value.message.t === "gai-chunk")).toHaveLength(index + 1));
    }
    expect(sent.filter(value => value.message.t === "gai-chunk").map(value => (value.message as { offset: number }).offset))
      .toEqual([0, SONG_FRAGMENT_BYTES, SONG_FRAGMENT_BYTES, 0]);
    host.stopSession();
  });
  it("makes room for a fresh delivery once the earlier deliveries are complete", async () => {
    const { host, sent, list, read } = setup();
    host.publish("share", ["b", "c", "d"].map(char => ({ ...song, id: `ai:${char.repeat(64)}`, partId: `f:${char.repeat(64)}` })));
    const { songs } = list();
    for (const [index, { gid }] of songs.entries()) {
      host.receive("peer", { t: "gai-fetch", gid, offset: 0 });
      await vi.waitFor(() => expect(sent.filter(({ message }) => message.t === "gai-chunk")).toHaveLength(index + 1));
    }
    expect(read).toHaveBeenCalledTimes(3);
    host.stopSession();
  });
});
describe("GLOBAL AI preview memory", () => {
  const gid = `g:${"c".repeat(22)}`;
  const offer = { gid, title: "試聴", bytes: 3, mime: "audio/mpeg" };
  it("receives only after hello, retrieves only on demand and clears on peer departure", async () => {
    const { host, read, sent, catalog } = setup();
    host.publish("receive", []); host.hello("peer");
    host.receive("stranger", { t: "gai-list", rev: 1, songs: [offer] });
    expect(host.catalog).toEqual([]);
    host.receive("peer", { t: "gai-list", rev: 1, songs: [offer] });
    expect(host.catalog).toEqual([{ ...offer, peer: "peer" }]);
    expect(read).not.toHaveBeenCalled();
    expect(sent.some(value => value.message.t === "gai-fetch")).toBe(false);
    const result = host.preview("peer", gid);
    host.receive("peer", { t: "gai-chunk", gid, offset: 0, data: encodeSongBytes(audio) });
    expect(new Uint8Array(await (await result).audio.arrayBuffer())).toEqual(audio);
    host.peerLeft("peer"); expect(host.catalog).toEqual([]); expect(catalog).toHaveBeenLastCalledWith([]);
    await expect(host.preview("peer", gid)).rejects.toThrow();
  });
  it("rejects byte mismatch and invalid magic, then clears pending and cached previews", async () => {
    const { host } = setup();
    host.receive("peer", { t: "gai-list", rev: 1, songs: [offer] });
    for (const bytes of [new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])]) {
      const result = host.preview("peer", gid);
      host.receive("peer", { t: "gai-chunk", gid, offset: 0, data: encodeSongBytes(bytes) });
      await expect(result).rejects.toThrow();
    }
    const pending = host.preview("peer", gid);
    host.publish("off", []);
    await expect(pending).rejects.toThrow(); expect(host.catalog).toEqual([]);
  });
  it("fetches fragments sequentially and retries a missing fragment three times", async () => {
    vi.useFakeTimers();
    const { host, sent } = setup();
    host.receive("peer", { t: "gai-list", rev: 1, songs: [{ ...offer, bytes: SONG_FRAGMENT_BYTES + 1 }] });
    const pending = host.preview("peer", gid);
    const rejection = expect(pending).rejects.toThrow();
    await expect(host.preview("peer", gid)).rejects.toThrow();
    const first = new Uint8Array(SONG_FRAGMENT_BYTES); first.set(audio);
    host.receive("peer", { t: "gai-chunk", gid, offset: 0, data: encodeSongBytes(first) });
    expect(sent.at(-1)!.message).toEqual({ t: "gai-fetch", gid, offset: SONG_FRAGMENT_BYTES });
    await vi.advanceTimersByTimeAsync(4000); await rejection;
    expect(sent.filter(value => value.message.t === "gai-fetch")).toHaveLength(5);
  });
  it("evicts the oldest of two cached songs and rejects stale catalog revisions", async () => {
    const { host, sent } = setup();
    const songs = ["d", "e", "f"].map(char => ({ ...offer, gid: `g:${char.repeat(22)}` }));
    host.receive("peer", { t: "gai-list", rev: 2, songs });
    for (const song of songs) {
      const pending = host.preview("peer", song.gid);
      host.receive("peer", { t: "gai-chunk", gid: song.gid, offset: 0, data: encodeSongBytes(audio) });
      await pending;
    }
    const before = sent.length;
    await host.preview("peer", songs[2].gid);
    expect(sent).toHaveLength(before);
    const pending = host.preview("peer", songs[0].gid);
    expect(sent.at(-1)!.message.t).toBe("gai-fetch");
    host.cancelPreview(); await expect(pending).rejects.toThrow();
    host.receive("peer", { t: "gai-list", rev: 3, songs: [] });
    host.receive("peer", { t: "gai-list", rev: 2, songs });
    expect(host.catalog).toEqual([]);
  });
  it("enforces the 60-second total deadline despite continuing fragment progress", async () => {
    vi.useFakeTimers();
    const { host } = setup();
    host.receive("peer", { t: "gai-list", rev: 1, songs: [{ ...offer, bytes: 100 * SONG_FRAGMENT_BYTES }] });
    const pending = host.preview("peer", gid);
    const rejection = expect(pending).rejects.toThrow();
    const fragment = new Uint8Array(SONG_FRAGMENT_BYTES); fragment.set(audio);
    for (let index = 0; index < 66; index++) {
      await vi.advanceTimersByTimeAsync(900);
      host.receive("peer", { t: "gai-chunk", gid, offset: index * SONG_FRAGMENT_BYTES, data: encodeSongBytes(fragment) });
    }
    await vi.advanceTimersByTimeAsync(600);
    await rejection;
  });
});
