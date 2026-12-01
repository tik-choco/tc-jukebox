// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NowPlayingListened, NowPlayingState } from "../src/shared/messages";

describe("再生中サイトからの通知", () => {
  let now = 0;
  const sendListened = vi.fn(async (_message: NowPlayingListened) => ({ accepted: true }));
  const sendMessage = vi.fn((message: NowPlayingListened | NowPlayingState) => message.type === "np-listened" ? sendListened(message) : Promise.resolve({ accepted: true }));
  let session: { metadata: { title: string; artist: string; album: string; artwork: { src: string }[] }; playbackState: string };
  let consent: unknown;
  let storageChanged: (changes: Record<string, { newValue?: unknown }>, area: string) => void;
  let runtimeMessage: (message: { type: string }, sender: { id?: string }) => void;
  let navigationListeners: [string, EventListenerOrEventListenerObject][];

  beforeEach(() => {
    vi.useFakeTimers();
    navigationListeners = [];
    const addEventListener = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
      if (type === "yt-navigate-start" || type === "yt-navigate-finish") navigationListeners.push([type, listener]);
      addEventListener(type, listener, options);
    });
    now = 0;
    sendListened.mockReset().mockResolvedValue({ accepted: true });
    sendMessage.mockClear();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    consent = { version: 1, decidedAt: 1, global: "off", autoImport: true, allSites: false };
    vi.stubGlobal("chrome", {
      runtime: { id: "test", sendMessage, onMessage: { addListener: vi.fn(listener => { runtimeMessage = listener; }) } },
      storage: {
        local: { get: vi.fn(async () => ({ consent })) },
        onChanged: { addListener: vi.fn(listener => { storageChanged = listener; }) },
      },
    });
    session = { metadata: { title: "曲", artist: "アーティスト", album: "アルバム", artwork: [] }, playbackState: "playing" };
    Object.defineProperty(navigator, "mediaSession", { value: session, configurable: true });
    document.body.replaceChildren();
    location.href = "https://open.spotify.com/";
  });

  afterEach(() => {
    for (const [type, listener] of navigationListeners) document.removeEventListener(type, listener);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function seconds(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      now += 1_000;
      await vi.advanceTimersByTimeAsync(1_000);
    }
  }

  function states(): NowPlayingState[] {
    return sendMessage.mock.calls.map(([message]) => message).filter(message => message.type === "np-state");
  }

  it.each([undefined, { version: 0, decidedAt: 1, global: "share", autoImport: true, allSites: false },
    { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false }])("同意がないか自動取り込みが無効なら読み取りも送信もしない %j", async value => {
    consent = value;
    const read = vi.fn(() => session);
    Object.defineProperty(navigator, "mediaSession", { get: read, configurable: true });
    await import("../src/content/nowplaying");
    await seconds(60);
    expect(read).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("同意を取り消すと直ちに停止し、再同意後は30秒を数え直す", async () => {
    await import("../src/content/nowplaying");
    await seconds(20);
    storageChanged({ consent: {} }, "local");
    sendMessage.mockClear();
    await seconds(60);
    expect(sendMessage).not.toHaveBeenCalled();
    storageChanged({ consent: { newValue: consent } }, "local");
    await seconds(29);
    expect(sendListened).not.toHaveBeenCalled();
    await seconds(1);
    expect(sendListened).toHaveBeenCalledTimes(1);
  });

  it("非音楽のYouTube動画も自動取り込み同意がある間だけ表示通知する", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    session.metadata.album = "";
    consent = { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false };
    await import("../src/content/nowplaying");
    await seconds(45);
    expect(sendMessage).not.toHaveBeenCalled();
    storageChanged({ consent: { newValue: { ...consent as object, autoImport: true } } }, "local");
    expect(states().at(-1)).toMatchObject({ title: "曲", artist: "アーティスト", playing: true });
    await seconds(45);
    expect(sendListened).not.toHaveBeenCalled();
    storageChanged({ consent: { newValue: consent } }, "local");
    session.metadata.title = "別の動画";
    sendMessage.mockClear();
    await seconds(45);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("re-publishes a rejected YouTube snapshot on player release without waiting 30 seconds", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    session.metadata.album = "";
    sendMessage.mockResolvedValueOnce({ accepted: false });
    await import("../src/content/nowplaying");
    await seconds(1);
    expect(states()).toHaveLength(1);
    runtimeMessage({ type: "np-refresh" }, { id: "other" });
    expect(states()).toHaveLength(1);
    runtimeMessage({ type: "np-refresh" }, { id: "test" });
    expect(states()).toHaveLength(2);
    expect(states().at(-1)).toMatchObject({ title: "曲", artist: "アーティスト", playing: true });
    expect(sendListened).not.toHaveBeenCalled();
  });

  it("通常の YouTube は非音楽動画も表示するが、音楽の手がかりがある場合だけ累計30秒で自動取り込みする", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    session.metadata.album = "";
    await import("../src/content/nowplaying");
    await seconds(45);
    expect(states()).toEqual([{ type: "np-state", title: "曲", artist: "アーティスト", album: undefined, playing: true }]);
    expect(sendListened).not.toHaveBeenCalled();
    session.metadata.artist = "Fixture Artist - Topic";
    await seconds(30);
    expect(sendListened).not.toHaveBeenCalled();
    await seconds(1);
    expect(sendListened).toHaveBeenCalledExactlyOnceWith({ type: "np-listened", eventId: expect.any(String),
      title: "曲", artist: "Fixture Artist - Topic", album: undefined });
  });

  it("YouTube の SPA 遷移で古い Media Session の曲を消し、更新された曲だけを再送する", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    await import("../src/content/nowplaying");
    await seconds(20);
    history.pushState({}, "", "/watch?v=dummyVid002");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    // Metadata still belongs to the previous video, including after a playback-state change.
    session.playbackState = "paused";
    await seconds(1);
    session.playbackState = "playing";
    await seconds(40);
    expect(states()).toHaveLength(2);
    expect(sendListened).not.toHaveBeenCalled();
    session.metadata.title = "次の曲";
    await seconds(1);
    expect(states().at(-1)).toMatchObject({ title: "次の曲", playing: true });
    await seconds(30);
    expect(sendListened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "次の曲" }));
  });

  it("同じメタデータの別動画でも新しい MediaMetadata を再送し、非音楽動画も表示する", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    await import("../src/content/nowplaying");
    history.pushState({}, "", "/watch?v=dummyVid002");
    session.metadata = { ...session.metadata };
    // URL polling also works when yt-navigate-finish is not dispatched.
    await seconds(1);
    expect(states()).toEqual([states()[0], states()[0]]);
    // The background may discard the snapshot on the loading event after that poll.
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(states()).toEqual([states()[0], states()[0], states()[0]]);
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(states()).toHaveLength(3);
    history.pushState({}, "", "/watch?v=dummyVid003");
    session.metadata = { ...session.metadata, title: "音楽ではない動画", album: "" };
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(states().at(-1)).toEqual({ type: "np-state", title: "音楽ではない動画", artist: "アーティスト", album: undefined, playing: true });
    await seconds(5);
    expect(states()).toHaveLength(4);
  });

  it("実測した YouTube のアルバム内遷移で、広告を経て次の Topic 曲を通知する", async () => {
    const epoch = Date.now();
    vi.mocked(performance.now).mockImplementation(() => Date.now() - epoch);
    const metadata = (title: string, artist: string, video: string) => ({
      title, artist, album: "", artwork: [{ src: `https://i.ytimg.com/vi/${video}/hqdefault.jpg` }],
    });
    const artist = "Daft Punk - Topic";
    location.href = "https://www.youtube.com/watch?v=zKSsP2084nU";
    session.metadata = metadata("Give Life Back to Music", artist, "zKSsP2084nU");
    await import("../src/content/nowplaying");
    await vi.advanceTimersByTimeAsync(15_000);
    const click = Date.now();
    const at = (ms: number) => vi.advanceTimersByTimeAsync(click + ms - Date.now());
    // Chrome 158 trace, milliseconds from the playlist link click. playbackState
    // stayed "playing" through the ad. YouTube also replaced objects with equal fields.
    await at(31);
    document.dispatchEvent(new Event("yt-navigate-start"));
    await at(44);
    history.pushState({}, "", "/watch?v=_vOcbrUsmjM");
    await at(551);
    session.metadata = metadata("Video ad", "Video ad upload channel", "lrPNA4ekdf4");
    await at(931);
    document.dispatchEvent(new Event("yt-navigate-finish"));
    await at(937);
    session.metadata = { ...session.metadata };
    await at(6976);
    // Even transient non-music metadata can be previewed, but never counted as a listen.
    expect(states().at(-1)).toEqual({ type: "np-state", title: "Video ad", artist: "Video ad upload channel", album: undefined, playing: true });
    session.metadata = metadata("The Game of Love", artist, "_vOcbrUsmjM");
    await at(7738);
    session.metadata = { ...session.metadata };
    await at(15_000);
    expect(states()).toEqual([
      { type: "np-state", title: "Give Life Back to Music", artist, album: undefined, playing: true },
      { type: "np-state", title: "Video ad", artist: "Video ad upload channel", album: undefined, playing: true },
      { type: "np-state", title: "The Game of Love", artist, album: undefined, playing: true },
    ]);
    expect(sendListened).not.toHaveBeenCalled();
  });

  it.each([false, true])("YouTube: metadata が URL より先に1回以上 poll されても新曲を再送する（同一オブジェクト=%s）", async reuse => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    await import("../src/content/nowplaying");
    await seconds(10);
    if (reuse) session.metadata.title = "Next";
    else session.metadata = { ...session.metadata, title: "Next" };
    await seconds(2);
    expect(states().at(-1)).toMatchObject({ title: "Next" });
    history.pushState({}, "", "/watch?v=dummyVid002");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(states().at(-1)).toMatchObject({ title: "Next" });
    await seconds(30);
    expect(sendListened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "Next" }));
  });

  it("YouTube: navigate-start 以降に先行した metadata を長い遷移でも失わない", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    await import("../src/content/nowplaying");
    await seconds(10);
    document.dispatchEvent(new Event("yt-navigate-start"));
    session.metadata.title = "Next";
    await seconds(10);
    history.pushState({}, "", "/watch?v=dummyVid002");
    await seconds(1);
    document.dispatchEvent(new Event("yt-navigate-finish"));
    expect(states().at(-1)).toMatchObject({ title: "Next" });
  });

  it("YouTube: URL が先に変わった場合は新しい metadata が来るまで旧曲を送らない", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    await import("../src/content/nowplaying");
    history.pushState({}, "", "/watch?v=dummyVid002");
    await seconds(1);
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    await seconds(10);
    session.metadata = { ...session.metadata, title: "Next" };
    await seconds(1);
    expect(states().at(-1)).toMatchObject({ title: "Next" });
    // A change already consumed for video 2 must not be reused for video 3.
    history.pushState({}, "", "/watch?v=dummyVid003");
    await seconds(1);
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    await seconds(40);
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    expect(sendListened).not.toHaveBeenCalled();
  });

  it("YouTube: Media Session のサムネイルの ID が URL と一致するまで古い曲を表示しない", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    session.metadata.artwork = [{ src: "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg" }];
    await import("../src/content/nowplaying");
    session.metadata.title = "Corrected old title";
    await seconds(1);
    history.pushState({}, "", "/watch?v=dummyVid002");
    await seconds(1);
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    // Even a replacement object with old artwork is not evidence of a new video.
    session.metadata = { ...session.metadata };
    await seconds(20);
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    session.metadata.title = "Next";
    session.metadata.artwork = [{ src: "https://i.ytimg.com/vi_webp/dummyVid002/hqdefault.webp" }];
    await seconds(1);
    expect(states().at(-1)).toEqual({ type: "np-state", title: "Next", artist: "アーティスト", album: "アルバム", playing: true });
  });

  it("YouTube: URL より十分前に新動画の artwork が来ても、対応する URL では確実に再送する", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    session.metadata.artwork = [{ src: "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg" }];
    await import("../src/content/nowplaying");
    session.metadata = { ...session.metadata, title: "Next", artwork: [{ src: "https://i.ytimg.com/vi/dummyVid002/hqdefault.jpg" }] };
    await seconds(10);
    expect(states().at(-1)).toMatchObject({ title: "Next" });
    history.pushState({}, "", "/watch?v=dummyVid002");
    await seconds(1);
    expect(states().at(-1)).toMatchObject({ title: "Next" });
    expect(states()).toHaveLength(3);
  });

  it("YouTube: artwork が古いままでも曲名が遷移後に変わったら新しい曲を表示する", async () => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    session.metadata.artwork = [{ src: "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg" }];
    await import("../src/content/nowplaying");
    history.pushState({}, "", "/watch?v=dummyVid002");
    await seconds(1);
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    session.metadata.title = "Next";
    await seconds(5);
    expect(states().at(-1)).toMatchObject({ title: "Next" });
    // Do not clear valid metadata just because artwork lags or uses another cover.
    await seconds(30);
    expect(sendListened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "Next" }));
  });

  it.each([
    [true, false, false], [true, false, true],
    [false, true, false], [false, true, true],
    [false, false, false], [false, false, true],
  ])("YouTube SPA: 音楽=%s → 音楽=%s で新しい表示に切り替える（metadata先=%s）", async (firstMusic, nextMusic, metadataFirst) => {
    location.href = "https://www.youtube.com/watch?v=dummyVid001";
    session.metadata = { title: "First", artist: firstMusic ? "First - Topic" : "First uploader", album: "", artwork: [] };
    await import("../src/content/nowplaying");
    expect(states().at(-1)).toMatchObject({ title: "First", artist: session.metadata.artist, playing: true });
    await seconds(10);
    const artist = nextMusic ? "Next - Topic" : "Next uploader";
    const nextState = { type: "np-state", title: "Next", artist, album: undefined, playing: true };
    const changeMetadata = () => { session.metadata = { ...session.metadata, title: "Next", artist }; };
    if (metadataFirst) {
      changeMetadata();
      await seconds(2);
      expect(states().at(-1)).toEqual(nextState);
    }
    history.pushState({}, "", "/watch?v=dummyVid002");
    document.dispatchEvent(new Event("yt-navigate-finish"));
    if (metadataFirst) {
      expect(states().at(-1)).toEqual(nextState);
    } else {
      expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
      await seconds(10);
      expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
      changeMetadata();
      await seconds(1);
    }
    expect(states().at(-1)).toEqual(nextState);
    await seconds(29);
    expect(sendListened).not.toHaveBeenCalled();
    await seconds(1);
    if (nextMusic) {
      expect(sendListened).toHaveBeenCalledExactlyOnceWith({
        type: "np-listened", eventId: expect.any(String), title: "Next", artist, album: undefined,
      });
    } else {
      await seconds(40);
      expect(states().at(-1)).toEqual(nextState);
      expect(sendListened).not.toHaveBeenCalled();
    }
  });

  it("現在の曲をすぐに表示通知し、変更がない間は再送しない", async () => {
    await import("../src/content/nowplaying");
    expect(states()).toEqual([{
      type: "np-state", title: "曲", artist: "アーティスト", album: "アルバム",
      playing: true,
    }]);
    await seconds(60);
    expect(states()).toHaveLength(1);
    expect(sendListened).toHaveBeenCalledTimes(1);
  });

  it("1秒未満の複数の変更をまとめ、曲・再生状態・アルバムの変更だけを通知する", async () => {
    await import("../src/content/nowplaying");
    session.metadata.title = "途中の曲";
    session.metadata.title = "次の曲";
    now += 999;
    await vi.advanceTimersByTimeAsync(999);
    expect(states()).toHaveLength(1);
    now++;
    await vi.advanceTimersByTimeAsync(1);
    expect(states()).toHaveLength(2);
    expect(states().at(-1)).toMatchObject({ title: "次の曲", playing: true });
    session.playbackState = "paused";
    await seconds(1);
    expect(states().at(-1)).toMatchObject({ playing: false });
    session.metadata.artwork = [{ src: "https://i.scdn.co/image/dummy" }];
    await seconds(1);
    expect(states()).toHaveLength(3);
    session.metadata.album = "別のアルバム";
    await seconds(1);
    expect(states().at(-1)).toMatchObject({ album: "別のアルバム" });
    session.metadata.artist = "別のアーティスト";
    await seconds(1);
    expect(states().at(-1)).toMatchObject({ artist: "別のアーティスト" });
    await seconds(5);
    expect(states()).toHaveLength(5);
    expect(sendListened).not.toHaveBeenCalled();
  });

  it("曲情報が消えたら一度だけ消去を通知し、復帰した曲を再び通知する", async () => {
    await import("../src/content/nowplaying");
    session.metadata.artist = "";
    await seconds(5);
    expect(states()).toHaveLength(2);
    expect(states().at(-1)).toEqual({ type: "np-state", cleared: true });
    session.metadata.artist = "アーティスト";
    await seconds(1);
    expect(states()).toHaveLength(3);
    expect(states().at(-1)).toMatchObject({ title: "曲", artist: "アーティスト" });
  });

  it("初回から曲情報がなければ消去を通知しない", async () => {
    session.metadata.title = "";
    await import("../src/content/nowplaying");
    await seconds(5);
    expect(states()).toEqual([]);
  });

  it("表示通知の一時的な送信失敗は1秒後に再試行し、成功後は変更まで再送しない", async () => {
    sendMessage.mockRejectedValueOnce(new Error("temporarily unavailable"));
    await import("../src/content/nowplaying");
    expect(states()).toHaveLength(1);
    await seconds(1);
    expect(states()).toHaveLength(2);
    expect(states()[1]).toEqual(states()[0]);
    await seconds(30);
    expect(states()).toHaveLength(2);
    expect(sendListened).toHaveBeenCalledTimes(1);
  });

  it("保存できなかった表示通知は30秒後に再試行する", async () => {
    sendMessage.mockResolvedValueOnce({ accepted: false });
    await import("../src/content/nowplaying");
    await seconds(29);
    expect(states()).toHaveLength(1);
    await seconds(1);
    expect(states()).toEqual([states()[0], states()[0]]);
  });

  it("表示通知の応答を待っている間も30秒の自動取り込みを続ける", async () => {
    let finishState!: (value: { accepted: boolean }) => void;
    sendMessage.mockImplementationOnce(() => new Promise(resolve => { finishState = resolve; }));
    await import("../src/content/nowplaying");
    await seconds(30);
    expect(states()).toHaveLength(1);
    expect(sendListened).toHaveBeenCalledTimes(1);
    finishState({ accepted: true });
    await seconds(1);
    expect(states()).toHaveLength(1);
  });

  it("30秒再生で送信し、同じ曲を繰り返し送らない", async () => {
    await import("../src/content/nowplaying");
    await seconds(29);
    expect(sendListened).not.toHaveBeenCalled();
    await seconds(1);
    expect(sendListened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "np-listened", title: "曲", artist: "アーティスト" }));
    await seconds(30);
    expect(sendListened).toHaveBeenCalledTimes(1);
    session.metadata.title = "次の曲";
    await seconds(31);
    expect(sendListened).toHaveBeenCalledTimes(2);
  });

  it("送信文字列を制限し、画像とページのリンクを送らない", async () => {
    const id = "DummySpotifyTrackId001";
    session.metadata = {
      title: "a".repeat(220), artist: "b".repeat(150), album: "c".repeat(220),
      artwork: [{ src: "https://example.com/image.jpg" }, { src: "https://i.scdn.co/image/example" }],
    };
    const widget = document.createElement("div");
    widget.dataset.testid = "now-playing-widget";
    const link = document.createElement("a");
    link.href = `/track/${id}`;
    widget.append(link);
    document.body.append(widget);
    await import("../src/content/nowplaying");
    await seconds(30);
    expect(states()).toEqual([{
      type: "np-state", title: "a".repeat(200), artist: "b".repeat(120), album: "c".repeat(200),
      playing: true,
    }]);
    expect(sendListened).toHaveBeenCalledExactlyOnceWith({
      type: "np-listened", eventId: expect.any(String), title: "a".repeat(200), artist: "b".repeat(120), album: "c".repeat(200),
    });
  });

  it("Media Sessionがnoneのときはページのメディア要素を参照しない", async () => {
    session.playbackState = "none";
    const audio = document.createElement("audio");
    Object.defineProperties(audio, { paused: { value: false }, ended: { value: false }, readyState: { value: 3 } });
    document.body.append(audio);
    await import("../src/content/nowplaying");
    await seconds(30);
    expect(sendListened).not.toHaveBeenCalled();
  });

  it("pausedの時間と情報がない曲を通知しない", async () => {
    session.playbackState = "paused";
    await import("../src/content/nowplaying");
    await seconds(40);
    expect(sendListened).not.toHaveBeenCalled();
    session.playbackState = "playing";
    session.metadata.artist = "";
    await seconds(40);
    expect(sendListened).not.toHaveBeenCalled();
  });

  it("一時停止中にメタ情報が消えても同じ曲の再生時間を保持する", async () => {
    await import("../src/content/nowplaying");
    await seconds(15);
    session.metadata.artist = "";
    session.playbackState = "paused";
    await seconds(60);
    session.metadata.artist = "アーティスト";
    session.playbackState = "playing";
    await seconds(15);
    expect(sendListened).not.toHaveBeenCalled();
    await seconds(1);
    expect(sendListened).toHaveBeenCalledTimes(1);
  });

  it("自動取り込みがオフで拒否された同じ曲を、オンになってから再送する", async () => {
    let autoImport = false;
    sendListened.mockImplementation(async () => ({ accepted: autoImport }));
    await import("../src/content/nowplaying");
    await seconds(30);
    expect(sendListened).toHaveBeenCalledTimes(1);
    autoImport = true;
    await seconds(29);
    expect(sendListened).toHaveBeenCalledTimes(1);
    await seconds(1);
    expect(sendListened).toHaveBeenCalledTimes(2);
    await seconds(60);
    expect(sendListened).toHaveBeenCalledTimes(2);
  });

  it("送信失敗後は30秒待って同じ曲を再送する", async () => {
    sendListened.mockRejectedValueOnce(new Error("temporarily unavailable"));
    await import("../src/content/nowplaying");
    await seconds(30);
    expect(sendListened).toHaveBeenCalledTimes(1);
    await seconds(29);
    expect(sendListened).toHaveBeenCalledTimes(1);
    await seconds(1);
    expect(sendListened).toHaveBeenCalledTimes(2);
    expect(sendListened.mock.calls[1]![0].eventId).toBe(sendListened.mock.calls[0]![0].eventId);
    await seconds(30);
    expect(sendListened).toHaveBeenCalledTimes(2);
  });

  it("再生位置が取れないときは長く聴き続けても同じ曲を1回だけ数える", async () => {
    await import("../src/content/nowplaying");
    await seconds(600);
    expect(sendListened).toHaveBeenCalledTimes(1);
    session.playbackState = "paused";
    await seconds(60);
    session.playbackState = "playing";
    await seconds(600);
    expect(sendListened).toHaveBeenCalledTimes(1);
  });

  it("再生位置が取れない要素だけなら経過時間で新しい再生にしない", async () => {
    const audio = document.createElement("audio");
    Object.defineProperties(audio, { readyState: { value: 3 }, paused: { value: false }, duration: { value: 60 }, currentTime: { value: NaN } });
    document.body.append(audio);
    const video = document.createElement("video");
    Object.defineProperties(video, { readyState: { value: 3 }, paused: { value: true } });
    document.body.append(video);
    await import("../src/content/nowplaying");
    await seconds(400);
    expect(sendListened).toHaveBeenCalledTimes(1);
  });

  it("応答待ちの送信を重複させず、前の曲の受理で次の曲を通知済みにしない", async () => {
    let acceptFirst!: (value: { accepted: boolean }) => void;
    sendListened.mockImplementationOnce(() => new Promise(resolve => { acceptFirst = resolve; }));
    await import("../src/content/nowplaying");
    await seconds(60);
    expect(sendListened).toHaveBeenCalledTimes(1);
    session.metadata.title = "次の曲";
    await seconds(1);
    acceptFirst({ accepted: true });
    await seconds(30);
    expect(sendListened).toHaveBeenCalledTimes(2);
    expect(sendListened).toHaveBeenNthCalledWith(2, expect.objectContaining({ title: "次の曲" }));
  });
});
