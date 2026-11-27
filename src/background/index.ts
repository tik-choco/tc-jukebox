import { MAX_SHARED_TRACKS } from "../core/constants";
import { entryRating, normalizeTags, tasteProfile } from "../core/features";
import { sanitizeTrack, toWireTrack } from "../core/protocol";
import { recommend, trackKeys } from "../core/recommender";
import type { LibraryEntry, Track } from "../core/types";
import type {
  DashboardRequest, DashboardResult, OffscreenEvent, OverlayInbound, OverlayOutbound, PublishMessage, YoutubeInbound,
} from "../shared/messages";
import { connectSpotify, enrichTrack, importTopTracks, refreshSpotify, SpotifyApiError } from "../shared/spotify";
import { defaultSettings, readLocal, writeLocal } from "../shared/storage";
import type { LocalData, Settings, SpotifyAuth } from "../shared/storage";
import { fetchYouTubeTrack, parseYouTubeUrl, youtubeThumbnail } from "../shared/youtube";
import { expirePeers } from "./peers";
import { createPlayerController } from "./player";
import { startDevReload } from "./dev-reload";

declare const __DEV__: boolean;

typeof __DEV__ !== "undefined" && __DEV__ && startDevReload();

const dashboardUrl = chrome.runtime.getURL("dashboard.html");
const offscreenUrl = chrome.runtime.getURL("offscreen.html");
const peerExpiryAlarm = "peer-expiry";
const overlays = new Set<chrome.runtime.Port>();
const youtubePorts = new Map<number, chrome.runtime.Port>();
const nearby = new Set<string>();
let local: LocalData;
let offscreenContext: chrome.runtime.ExtensionContext | undefined;
let initialized: Promise<void> | undefined;
let pending = Promise.resolve();
let recommendationTimer: ReturnType<typeof setTimeout> | undefined;
let lastPublish: string | undefined;
let spotifyConnecting = false;
let spotifyGeneration = 0;
let spotifyRefresh: { auth: SpotifyAuth; promise: Promise<SpotifyAuth> } | undefined;
let dataGeneration = 0;
let stateQueued = false;

function run<T>(task: () => Promise<T>): Promise<T> {
  const operation = pending.then(async () => {
    await (initialized ??= initialize().catch((error) => {
      initialized = undefined;
      throw error;
    }));
    return task();
  });
  pending = operation.then(() => undefined, () => undefined);
  return operation;
}

function enqueue(task: () => Promise<unknown>): void {
  void run(task).catch(() => console.warn("TC Jukebox の処理を完了できませんでした。"));
}

function errorResult(error: unknown): DashboardResult {
  const message = error instanceof Error ? error.message : "";
  return { ok: false, error: /[\u3000-\u9fff]/.test(message) ? message : "処理に失敗しました。時間をおいてお試しください。" };
}

async function save(patch: Partial<LocalData>): Promise<void> {
  await writeLocal(patch);
  local = { ...local, ...patch };
  if (patch.library) {
    scheduleRecommendations();
    enqueue(syncOffscreen);
  }
  queueOverlayState();
}

const player = createPlayerController({
  getData: async () => ({ ...local, library: structuredClone(local.library) }),
  save,
  changed: queueOverlayState,
  runSerialized: enqueue,
});

function queueOverlayState(): void {
  if (stateQueued || !overlays.size) return;
  stateQueued = true;
  enqueue(async () => {
    stateQueued = false;
    await sendOverlayState();
  });
}

function postOverlay(port: chrome.runtime.Port, message: OverlayOutbound): void {
  try { port.postMessage(message); } catch { overlays.delete(port); }
}

async function sendOverlayState(ports: Iterable<chrome.runtime.Port> = overlays): Promise<void> {
  const state = await player.view({
    peers: local.peers,
    onlinePeerIds: new Set(local.onlinePeerIds),
    network: local.network,
    overlayEnabled: local.settings.overlayEnabled,
  });
  for (const port of ports) {
    if (!overlays.has(port)) continue;
    const tabId = port.sender?.tab?.id;
    postOverlay(port, { type: "state", state, overlayUi: local.overlayUi, isPlayerTab: tabId !== undefined && tabId === player.tabId });
  }
}

function scheduleRecommendations(): void {
  clearTimeout(recommendationTimer);
  recommendationTimer = setTimeout(() => enqueue(async () => {
    await prunePeers(false);
    await save({ recommendations: recommend(local.library, Object.values(local.peers)) });
  }), 1000);
}

async function prunePeers(recalculate = true): Promise<void> {
  const peers = expirePeers(local.peers);
  if (peers === local.peers) return;
  const onlinePeerIds = local.onlinePeerIds.filter((id) => Object.hasOwn(peers, id));
  for (const id of Object.keys(local.peers)) if (!Object.hasOwn(peers, id)) nearby.delete(id);
  await save(recalculate
    ? { peers, onlinePeerIds, recommendations: recommend(local.library, Object.values(peers)) }
    : { peers, onlinePeerIds });
}

async function networkStatus(network: LocalData["network"]): Promise<void> {
  if (network !== "online") {
    nearby.clear();
    if (local.onlinePeerIds.length || Object.values(local.peers).some((peer) => peer.nearby)) {
      const peers = Object.fromEntries(Object.entries(local.peers).map(([id, peer]) => [id, { ...peer, nearby: false }]));
      await save({ network, peers, onlinePeerIds: [] });
      scheduleRecommendations();
      return;
    }
  }
  if (local.network !== network) await save({ network });
}

async function findOffscreen(): Promise<chrome.runtime.ExtensionContext | undefined> {
  const [context] = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl] });
  return context;
}

async function syncOffscreen(): Promise<void> {
  try {
    let context = await findOffscreen();
    if (!context) {
      offscreenContext = undefined;
      lastPublish = undefined;
      await networkStatus("connecting");
      await chrome.offscreen.createDocument({
        url: "offscreen.html", reasons: [chrome.offscreen.Reason.WEB_RTC],
        justification: "WebRTC でピアの共有曲を受け取るため",
      });
      context = await findOffscreen();
    }
    if (offscreenContext?.contextId !== context?.contextId) lastPublish = undefined;
    offscreenContext = context;
    await publish();
  } catch {
    await networkStatus("error");
  }
}

async function publish(force = false): Promise<void> {
  if (!local.nodeId) await save({ nodeId: crypto.randomUUID() });
  const tracks = local.library.filter((entry) => entry.shared).slice(0, MAX_SHARED_TRACKS)
    .map((entry) => ({ track: toWireTrack(entry.track), rating: entryRating(entry) }));
  const digestBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(tracks)));
  const digest = [...new Uint8Array(digestBytes)].map((value) => value.toString(16).padStart(2, "0")).join("");
  let revision = local.publishRevision;
  if (revision?.digest !== digest) {
    revision = { digest, rev: Math.max(Date.now(), (revision?.rev ?? 0) + 1) };
    await save({ publishRevision: revision });
  }
  const message: PublishMessage = {
    target: "offscreen", type: "publish", nodeId: local.nodeId!,
    name: local.settings.displayName, profile: tasteProfile(local.library), rev: revision.rev, tracks,
  };
  const serialized = JSON.stringify(message);
  if (!force && lastPublish === serialized) return;
  const response: { ok?: boolean } | undefined = await chrome.runtime.sendMessage(message);
  if (response?.ok) lastPublish = serialized;
}

async function initialize(): Promise<void> {
  local = await readLocal();
  const alarm = await chrome.alarms.get(peerExpiryAlarm);
  if (alarm?.periodInMinutes !== 60) await chrome.alarms.create(peerExpiryAlarm, { periodInMinutes: 60 });
  for (const peer of Object.values(local.peers)) if (peer.nearby && local.onlinePeerIds.includes(peer.id)) nearby.add(peer.id);
  await prunePeers();
  await player.initialize();
  await syncOffscreen();
  scheduleRecommendations();
}

async function handleOffscreen(event: OffscreenEvent, documentId?: string): Promise<void> {
  if (documentId && offscreenContext?.documentId && documentId !== offscreenContext.documentId) return;
  if (event.nodeId && event.nodeId !== local.nodeId) return;
  if (event.type === "offscreen-ready") {
    await publish(true);
    return;
  }
  await prunePeers();
  if (event.type === "net-status") {
    await networkStatus(event.status);
    return;
  }
  const { id } = event;
  if (!id || id === local.nodeId) return;
  const peer = Object.hasOwn(local.peers, id) ? local.peers[id] : undefined;
  const online = new Set(local.onlinePeerIds);
  let recalculate = true;
  if (event.type === "peer-aoi") {
    if (event.nearby) nearby.add(id);
    else nearby.delete(id);
    if (!peer || !online.has(id) || peer.nearby === event.nearby) return;
    await save({ peers: { ...local.peers, [id]: { ...peer, nearby: event.nearby, lastSeen: Date.now() } } });
  } else if (event.type === "peer-hello") {
    recalculate = !peer || !online.has(id) || peer.name !== event.name || peer.nearby !== nearby.has(id)
      || JSON.stringify(peer.profile) !== JSON.stringify(event.profile);
    online.add(id);
    await save({
      peers: {
        ...local.peers,
        [id]: { id, name: event.name, profile: event.profile, tracks: peer?.tracks ?? [], lastSeen: Date.now(), nearby: nearby.has(id) },
      },
      onlinePeerIds: [...online],
    });
  } else if (event.type === "peer-list") {
    if (!online.has(id) || !peer) return;
    recalculate = JSON.stringify(peer.tracks) !== JSON.stringify(event.tracks);
    await save({ peers: { ...local.peers, [id]: { ...peer, tracks: event.tracks, lastSeen: Date.now() } } });
  } else {
    nearby.delete(id);
    if (!online.delete(id) || !peer) return;
    await save({
      peers: { ...local.peers, [id]: { ...peer, nearby: false, lastSeen: Date.now() } },
      onlinePeerIds: [...online],
    });
  }
  if (recalculate) scheduleRecommendations();
}

function addEntries(tracks: Track[], liked = false): LibraryEntry[] {
  const library = [...local.library];
  const index = new Map<string, number>();
  library.forEach((entry, at) => {
    for (const key of trackKeys(entry.track)) if (!index.has(key)) index.set(key, at);
  });
  for (const track of tracks) {
    const at = trackKeys(track).map((key) => index.get(key)).find((value) => value !== undefined);
    if (at !== undefined) {
      const entry = library[at];
      const tags = normalizeTags([...entry.track.tags, ...track.tags]);
      const spotifyId = entry.track.spotifyId ?? track.spotifyId;
      const youtubeId = entry.track.youtubeId ?? track.youtubeId;
      const nextTrack = { ...entry.track, tags, spotifyId, youtubeId, id: youtubeId ? `yt:${youtubeId}` : entry.track.id };
      library[at] = { ...entry, track: nextTrack, liked: liked || entry.liked, disliked: entry.disliked && !liked };
      for (const key of trackKeys(nextTrack)) if (!index.has(key)) index.set(key, at);
    } else {
      for (const key of trackKeys(track)) index.set(key, library.length);
      library.push({ track, liked, disliked: false, shared: local.settings.shareByDefault, plays: 0, skips: 0, addedAt: Date.now() });
    }
  }
  return library;
}

async function addCurrent(tabId: number): Promise<void> {
  const { state, generation } = await run(async () => {
    if (tabId === player.tabId) throw new Error("再生タブ以外の YouTube 動画から追加してください。");
    return { state: player.metadataForTab(tabId), generation: dataGeneration };
  });
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url ? new URL(tab.url) : undefined;
  const videoId = url?.pathname === "/watch" ? parseYouTubeUrl(url.href) : undefined;
  if (!videoId) throw new Error("追加する曲の YouTube 視聴ページを開いてください。");
  const meta = state?.videoId === videoId && !state.ad ? state.meta : undefined;
  const tags = normalizeTags([...(meta?.keywords ?? []), ...(meta?.genre ? [meta.genre] : [])]);
  const track = meta?.title ? sanitizeTrack({
    title: meta.title, artist: meta.channel, youtubeId: videoId,
    artwork: youtubeThumbnail(videoId), durationSec: state?.duration, tags,
  }) : await fetchYouTubeTrack(videoId, tags);
  if (!track) throw new Error("動画の情報を取得できませんでした。");
  await saveAddedTrack(track, generation);
}

async function saveAddedTrack(track: Track, generation: number, liked = false): Promise<void> {
  await run(async () => {
    if (generation !== dataGeneration) throw new Error("ライブラリが初期化されました。再度追加してください。");
    await save({ library: addEntries([track], liked) });
  });
}

async function openDashboard(): Promise<void> {
  await syncOffscreen();
  await chrome.tabs.create({ url: dashboardUrl });
}

async function youtubeMessage(id: number, port: chrome.runtime.Port, message: YoutubeInbound): Promise<void> {
  if (youtubePorts.get(id) !== port) return;
  if (message.type === "yt-resolved") {
    if (id !== player.tabId) return;
    const tab = await chrome.tabs.get(id);
    const url = tab.url ? new URL(tab.url) : undefined;
    if (url?.pathname !== "/results" || url.searchParams.get("tcjb") !== "resolve") return;
  }
  await player.handleYoutube(id, message, port);
}

async function addCurrentFromOverlay(port: chrome.runtime.Port): Promise<void> {
  const id = port.sender?.tab?.id;
  if (id === undefined) return;
  try {
    await addCurrent(id);
    postOverlay(port, { type: "overlay-result", ok: true });
  } catch (error) {
    postOverlay(port, { type: "overlay-result", ...errorResult(error) });
  }
}

async function overlayMessage(message: Exclude<OverlayInbound, { type: "add-current" }>): Promise<void> {
  switch (message.type) {
    case "cmd":
      await player.command(message.cmd, message.value);
      break;
    case "open-dashboard":
      await openDashboard();
      break;
    case "overlay-ui": {
      const ui = message.overlayUi;
      if (ui && Number.isFinite(ui.x) && Number.isFinite(ui.y) && typeof ui.minimized === "boolean") {
        await save({ overlayUi: { x: ui.x, y: ui.y, minimized: ui.minimized } });
      }
      break;
    }
  }
}

function verifySpotifyGeneration(generation: number): void {
  if (generation !== spotifyGeneration) throw new Error("Spotify の設定が変更されました。再度お試しください。");
}

async function refreshSpotifyAuth(clientId: string, generation: number, auth: SpotifyAuth): Promise<SpotifyAuth> {
  verifySpotifyGeneration(generation);
  if (local.spotifyAuth && local.spotifyAuth !== auth) return local.spotifyAuth;
  if (spotifyRefresh?.auth === auth) return spotifyRefresh.promise;
  const promise = refreshSpotify(clientId, auth.refreshToken).then((next) => run(async () => {
    verifySpotifyGeneration(generation);
    await save({ spotifyAuth: next });
    return next;
  }));
  spotifyRefresh = { auth, promise };
  try { return await promise; }
  finally { if (spotifyRefresh?.promise === promise) spotifyRefresh = undefined; }
}

async function spotifyCall<T>(call: (token: string) => Promise<T>): Promise<{ result: T; generation: number }> {
  const { clientId, generation, auth } = await run(async () => ({
    clientId: local.settings.spotifyClientId, generation: spotifyGeneration, auth: local.spotifyAuth,
  }));
  if (!auth || !clientId) throw new Error("設定から Spotify に接続してください。");
  const current = auth.expiresAt <= Date.now() + 30_000 ? await refreshSpotifyAuth(clientId, generation, auth) : auth;
  try { return { result: await call(current.accessToken), generation }; }
  catch (error) {
    if (!(error instanceof SpotifyApiError) || error.status !== 401) throw error;
    const updated = await refreshSpotifyAuth(clientId, generation, current);
    return { result: await call(updated.accessToken), generation };
  }
}

async function spotifyConnect(): Promise<void> {
  if (spotifyConnecting) throw new Error("Spotify に接続中です。");
  spotifyConnecting = true;
  try {
    const { clientId, generation } = await run(async () => ({
      clientId: local.settings.spotifyClientId, generation: spotifyGeneration,
    }));
    const auth = await connectSpotify(clientId);
    await run(async () => {
      if (clientId !== local.settings.spotifyClientId || generation !== spotifyGeneration) {
        throw new Error("Spotify の設定が変更されました。再度接続してください。");
      }
      await save({ spotifyAuth: auth });
      spotifyGeneration++;
    });
  } finally { spotifyConnecting = false; }
}

async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const settings = { ...local.settings };
  if (typeof patch.displayName === "string") settings.displayName = patch.displayName.trim().slice(0, 40) || defaultSettings.displayName;
  if (typeof patch.spotifyClientId === "string") settings.spotifyClientId = patch.spotifyClientId.trim();
  for (const key of ["shareByDefault", "overlayEnabled", "openPlayerInForeground"] as const) {
    if (typeof patch[key] === "boolean") settings[key] = patch[key];
  }
  if (settings.spotifyClientId !== local.settings.spotifyClientId) {
    spotifyGeneration++;
    await save({ settings, spotifyAuth: undefined });
  } else await save({ settings });
  enqueue(syncOffscreen);
}

async function clearData(): Promise<void> {
  spotifyGeneration++;
  dataGeneration++;
  clearTimeout(recommendationTimer);
  if (await findOffscreen()) await chrome.offscreen.closeDocument();
  nearby.clear();
  offscreenContext = undefined;
  lastPublish = undefined;
  await player.reset();
  await chrome.storage.local.clear();
  local = await readLocal();
  await syncOffscreen();
}

type NetworkDashboardRequest = Extract<DashboardRequest, { type: "spotify-connect" | "spotify-import" | "enrich" | "library-add" }>;

async function dashboardNetworkMessage(message: NetworkDashboardRequest): Promise<void> {
  switch (message.type) {
    case "library-add": {
      if (!message.url) {
        await run(async () => {
          const track = sanitizeTrack(message.track);
          if (!track) throw new Error("追加する曲を確認できませんでした。");
          await save({ library: addEntries([track], message.liked === true) });
        });
        break;
      }
      const id = parseYouTubeUrl(message.url);
      if (!id) throw new Error("YouTube の動画 URL を入力してください。");
      const generation = await run(async () => dataGeneration);
      const track = sanitizeTrack(await fetchYouTubeTrack(id, message.tags));
      if (!track) throw new Error("追加する曲を確認できませんでした。");
      await saveAddedTrack(track, generation, message.liked === true);
      break;
    }
    case "spotify-connect":
      await spotifyConnect();
      break;
    case "spotify-import": {
      const { result, generation } = await spotifyCall(importTopTracks);
      await run(async () => {
        verifySpotifyGeneration(generation);
        await save({ library: addEntries(result, true) });
      });
      break;
    }
    case "enrich": {
      const entry = await run(async () => local.library.find(({ track }) => track.id === message.trackId));
      if (!entry) throw new Error("ライブラリに曲が見つかりませんでした。");
      const { result, generation } = await spotifyCall((token) => enrichTrack(entry.track, token));
      await run(async () => {
        verifySpotifyGeneration(generation);
        const keys = trackKeys(entry.track);
        const current = local.library.find((item) => item.addedAt === entry.addedAt && (
          item.track.id === entry.track.id || trackKeys(item.track).some((key) => keys.includes(key))
        ));
        if (!current) return;
        const addedTags = result.tags.filter((tag) => !entry.track.tags.includes(tag));
        const track = {
          ...current.track,
          spotifyId: result.spotifyId,
          artwork: result.artwork !== entry.track.artwork ? result.artwork : current.track.artwork,
          durationSec: result.durationSec !== entry.track.durationSec ? result.durationSec : current.track.durationSec,
          tags: normalizeTags([...current.track.tags, ...addedTags]),
        };
        await save({ library: local.library.map((item) => item === current ? { ...item, track } : item) });
      });
      break;
    }
  }
}

async function dashboardMessage(message: Exclude<DashboardRequest, NetworkDashboardRequest>): Promise<void> {
  switch (message.type) {
    case "library-update": {
      const { patch, trackId } = message;
      const library = local.library.map((entry) => {
        if (entry.track.id !== trackId) return entry;
        const disliked = patch.liked === true ? false : patch.disliked ?? entry.disliked;
        return {
          ...entry,
          liked: disliked ? false : patch.liked ?? entry.liked,
          disliked,
          shared: patch.shared ?? entry.shared,
          track: patch.tags ? { ...entry.track, tags: normalizeTags(patch.tags) } : entry.track,
        };
      });
      await save({ library });
      break;
    }
    case "library-remove":
      await save({ library: local.library.filter((entry) => entry.track.id !== message.trackId) });
      break;
    case "play":
      await player.play(message.source, message.index, message.trackId);
      break;
    case "settings-update":
      await updateSettings(message.settings);
      break;
    case "spotify-disconnect":
      spotifyGeneration++;
      await save({ spotifyAuth: undefined });
      break;
    case "clear-data":
      await clearData();
      break;
  }
}

chrome.runtime.onMessage.addListener((message: OffscreenEvent | DashboardRequest, sender, reply: (result: DashboardResult) => void) => {
  if (sender.id !== chrome.runtime.id || message?.target !== "background") return;
  if (sender.url === offscreenUrl) {
    enqueue(() => handleOffscreen(message as OffscreenEvent, sender.documentId));
    return;
  }
  if (sender.url?.split(/[?#]/, 1)[0] !== dashboardUrl) return;
  const request = message as DashboardRequest;
  const operation = request.type === "spotify-connect" || request.type === "spotify-import" ||
    request.type === "enrich" || request.type === "library-add"
    ? dashboardNetworkMessage(request) : run(() => dashboardMessage(request));
  void operation.then(() => reply({ ok: true }), (error) => reply(errorResult(error)));
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.sender?.id !== chrome.runtime.id || port.sender.frameId !== 0) return;
  const id = port.sender.tab?.id;
  if (id === undefined) return;
  if (port.name === "overlay") {
    overlays.add(port);
    port.onDisconnect.addListener(() => overlays.delete(port));
    port.onMessage.addListener((message: OverlayInbound) => {
      if (message.type === "add-current") void addCurrentFromOverlay(port);
      else enqueue(() => overlayMessage(message));
    });
    enqueue(async () => {
      await prunePeers();
      await sendOverlayState([port]);
      await syncOffscreen();
    });
  } else if (port.name === "yt" && port.sender.url?.startsWith("https://www.youtube.com/")) {
    youtubePorts.set(id, port);
    port.onDisconnect.addListener(() => { if (youtubePorts.get(id) === port) youtubePorts.delete(id); });
    enqueue(async () => {
      if (youtubePorts.get(id) === port) player.connectYoutube(port);
    });
    port.onMessage.addListener((message: YoutubeInbound) => enqueue(() => youtubeMessage(id, port, message)));
  }
});
chrome.tabs.onRemoved.addListener((id) => {
  youtubePorts.delete(id);
  enqueue(() => player.tabRemoved(id));
});
// "tabs" 権限は付けない (閲覧履歴の警告が出るため)。youtube.com のホスト権限だけで、
// YouTube 内の URL は見え、YouTube 外へ出ると tab.url が undefined になる。それを「離脱」とみなす。
chrome.tabs.onUpdated.addListener((id, { url, status }, tab) => {
  if (url === undefined && status !== "loading") return;
  const visible = url ?? tab.url;
  enqueue(() => player.tabUpdated(id, visible ?? "about:blank"));
});
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === peerExpiryAlarm) enqueue(prunePeers);
});
chrome.action.onClicked.addListener(() => enqueue(openDashboard));
chrome.runtime.onStartup.addListener(() => enqueue(syncOffscreen));
chrome.runtime.onInstalled.addListener(() => enqueue(syncOffscreen));
enqueue(async () => {});
