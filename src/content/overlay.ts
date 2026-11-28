import { sanitizeArtwork } from "../core/protocol";
import type { OverlayOutbound, OverlayState, OverlayVisibilityRequest, OverlayVisibilityScope, PlayerView } from "../shared/messages";
import { parseSpotifyUrl } from "../shared/spotify-embed";
import type { OverlayUi } from "../shared/storage";
import { createOverlayVideo } from "./overlay-video";
import { confirmInPagePlayback } from "../shared/in-page-consent";
import { createVolumeControl, volumeControlStyles } from "../shared/volume-control";
import { openPlaylistPicker } from "../shared/playlist-picker";
import { playlistPageTrackId } from "../shared/playlist-page";

const motion = {
  easeOut: "cubic-bezier(0.22, 1, 0.36, 1)",
  easeInOut: "cubic-bezier(0.65, 0, 0.35, 1)",
  fast: 120,
  duration: 220,
  slow: 320,
};

// カスタム要素名にすると、ページ側が先に同名の要素を登録して ElementInternals.shadowRoot から閉じた Shadow DOM に触れられるため、ふつうの div を使う。
const host = document.createElement("div");
host.dataset.tcJukeboxPlayer = "";
// Inline declarations protect the host box from page-wide element rules.
for (const [property, value] of Object.entries({ position: "fixed", "z-index": "2147483646", margin: "0", padding: "0", border: "0", background: "transparent", "box-shadow": "none", width: "auto", height: "auto", "min-width": "0", "min-height": "0", "max-width": "none", "max-height": "none", overflow: "visible" })) {
  host.style.setProperty(property, value, "important");
}
const root = host.attachShadow({ mode: "closed" });
const style = new CSSStyleSheet();
style.replaceSync(`
  :host { all: initial; position: fixed; z-index: 2147483646; display: none; --ease-out: ${motion.easeOut}; --ease-in-out: ${motion.easeInOut}; --dur-fast: ${motion.fast}ms; --dur: ${motion.duration}ms; --dur-slow: ${motion.slow}ms; }
  * { box-sizing: border-box; }
  ${volumeControlStyles}
  .player { width: min(318px, calc(100vw - 32px)); max-height: calc(100vh - 24px); color: #f2f2f5; background: rgb(28 28 33 / 96%); border: 1px solid #3a3a44; border-radius: 16px; box-shadow: 0 8px 32px #0003; font: 14px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; overflow: auto; }
  button { appearance: none; display: inline-flex; align-items: center; justify-content: center; border: 0; background: transparent; color: inherit; font: inherit; padding: 6px; cursor: pointer; border-radius: 8px; }
  button { position: relative; transition: transform var(--dur-fast) var(--ease-out); }
  button::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: #ffffff18; opacity: 0; pointer-events: none; transition: opacity var(--dur-fast) var(--ease-out); }
  button:hover::after { opacity: 1; }
  button:active:not(:disabled) { transform: scale(.94); }
  button:focus-visible, .progress:focus-visible, .pill:focus-visible { outline: 2px solid #b7a3ff; outline-offset: -3px; }
  button:disabled { opacity: .45; cursor: default; }
  svg { width: 20px; height: 20px; flex-shrink: 0; }
  .header { display: flex; align-items: center; gap: 8px; padding: 12px 12px 10px; font-size: 16px; font-weight: 700; cursor: grab; touch-action: none; user-select: none; }
  .header > svg { color: #b7a3ff; }
  .header span { flex: 1; }
  .header button { font-size: 18px; font-weight: 400; width: 28px; height: 28px; }
  .header .pause-minimize { width: auto; font-size: 13px; white-space: nowrap; }
  .body { padding: 0 13px; }
  .player.has-video { display: flex; flex-direction: column; overflow: hidden; }
  .has-video :is(.header, .pill, .footer) { flex: none; }
  .has-video .body { min-height: 0; overflow: auto; }
  .overlay-video { flex: none; height: 200px; min-width: 240px; background: #000; overflow: hidden;
    opacity: 1; transition: opacity var(--dur) var(--ease-out), display var(--dur) allow-discrete; }
  .overlay-video[hidden] { opacity: 0; }
  @starting-style { .overlay-video:not([hidden]) { opacity: .8; } }
  .overlay-video iframe { display: block; width: 100%; height: 100%; border: 0; }
  .minimized .overlay-video { width: 200px; min-width: 200px; margin: 0 auto; }
  .video-actions { padding: 0 13px; }
  .video-actions .video-panel { margin: 6px 0; }
  .video-notice { color: #b8b8c4; font-size: 12px; margin: 8px 0; }
  .video-resume { color: #b7a3ff; }
  @media (max-height: 360px) { .has-video .footer { display: none; } }
  .track { display: flex; align-items: center; gap: 10px; margin: 2px 0 14px; }
  .art { position: relative; flex: 0 0 64px; height: 64px; border-radius: 15px; background: linear-gradient(140deg, #b7a3ff, #67458a 48%, #222033); overflow: hidden; }
  .art img { width: 100%; height: 100%; object-fit: cover; }
  .details { position: relative; min-width: 0; flex: 1; }
  .title { position: relative; font-size: 17px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .artist { color: #b8b8c4; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .likes { color: #b8b8c4; font-size: 13px; }
  .heart { color: #b7a3ff; padding: 3px; }
  .page-label { color: #b7a3ff; font-size: 12px; margin-bottom: 3px; }
  .mix-source { color: #b7a3ff; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .page-row { display: flex; align-items: center; gap: 5px; margin-bottom: 10px; font-size: 12px; }
  .page-row span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .page-row button { flex-shrink: 0; padding: 4px; color: #b7a3ff; }
  .progress { height: 12px; width: 100%; cursor: pointer; display: flex; align-items: center; touch-action: none; }
  .rail { width: 100%; height: 3px; border-radius: 4px; background: #3a3a44; overflow: hidden; }
  .fill { height: 100%; width: 100%; transform: scaleX(0); transform-origin: left; background: #b7a3ff; border-radius: inherit; transition: transform 1s linear; }
  .fill.seeking { transition: none; }
  .controls { display: flex; gap: 10px; justify-content: center; align-items: center; padding: 9px 0 21px; }
  .controls button { width: 34px; height: 34px; }
  .controls .toggle { width: 44px; height: 44px; background: #b7a3ff; color: #201735; border-radius: 50%; }
  .footer { margin: 0 13px; padding: 13px 0 15px; border-top: 1px solid #3a3a44; display: flex; align-items: center; gap: 8px; font-weight: 600; }
  .footer .peer-info { flex: 1; display: inline-flex; align-items: center; gap: 8px; }
  .footer .peer-info[hidden] { display: none; }
  .footer .peer-info > svg { color: #a7dcc6; }
  .footer .peer-info span { flex: 1; }
  .footer > button:only-of-type { margin-left: auto; }
  .footer button { padding: 3px; }
  .notice { color: #b8b8c4; font-size: 12px; margin: 0 0 12px; }
  .empty, .add, .playlist-add, .page-playlist-add, .url-playlist-add, .open-panel, .play-here, .enable-in-page, .video-panel { display: flex; width: 100%; color: #b7a3ff; border: 1px solid #3a3a44; margin: 8px 0 14px; padding: 9px; }
  .pill { display: none; align-items: center; gap: 7px; padding: 7px 10px; cursor: grab; touch-action: none; user-select: none; }
  .pill button { width: 32px; height: 32px; border-radius: 50%; background: #b7a3ff; color: #201735; flex-shrink: 0; }
  .pill button:disabled { pointer-events: none; }
  .pill-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pill .pill-close { width: 24px; height: 24px; background: transparent; color: inherit; font-size: 18px; opacity: 0; transition: opacity var(--dur-fast) var(--ease-out); }
  .pill:hover .pill-close, .pill:focus-within .pill-close { opacity: 1; }
  .close-menu, .close-toast { position: fixed; color: #f2f2f5; background: #24242b; border: 1px solid #484852; border-radius: 12px; box-shadow: 0 8px 32px #0003; font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
  .close-menu { z-index: 2; width: min(250px, calc(100vw - 24px)); padding: 5px; }
  .close-menu button { display: flex; justify-content: flex-start; width: 100%; padding: 10px; text-align: left; }
  .close-toast { right: 16px; bottom: 16px; max-width: calc(100vw - 32px); padding: 8px 12px; display: flex; align-items: center; gap: 8px; z-index: 3; }
  .close-toast button { color: #b7a3ff; flex-shrink: 0; }
  @media (any-hover: none), (pointer: coarse) { .pill .pill-close { opacity: 1; } }
  .player.minimized { border-radius: 28px; }
  .minimized .header, .minimized .body, .minimized .footer { display: none; }
  .minimized .pill { display: flex; }
  .dragging .header, .dragging .pill { cursor: grabbing; }
  .dragging .overlay-video iframe { pointer-events: none; }
  .crossfade-old { position: absolute; inset: 0; pointer-events: none; }
  .icon-old { position: absolute; }
  .drag-shield { position: absolute; width: 100vw; height: 100vh; z-index: 1; background: transparent; cursor: grabbing; touch-action: none; }
  @media (prefers-reduced-motion: reduce) {
    button { transition: none; }
    button:active:not(:disabled) { transform: none; }
    button::after { transition-duration: 60ms; }
    .fill { transition: none; }
    .overlay-video { transition-duration: 60ms; }
  }
  [hidden] { display: none !important; }
`);
root.adoptedStyleSheets = [style];

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const paths = {
  wave: "M3 10v4m4-7v10m4-13v16m4-12v8m4-6v4",
  play: "M9 6l9 6-9 6Z",
  pause: "M9 7v10m6-10v10",
  prev: "M6 6v12m12-12-9 6 9 6Z",
  next: "M18 6v12M6 6l9 6-9 6Z",
  heart: "M20.5 5.5a5 5 0 0 0-7.1 0L12 7l-1.4-1.5a5 5 0 0 0-7.1 7.1L12 21l8.5-8.4a5 5 0 0 0 0-7.1Z",
  people: "M16 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m15-12a3 3 0 0 1 0 6m3 6v-2a4 4 0 0 0-2-3M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z",
  queue: "M4 6h12M4 11h9M4 16h7m7-10v11a2 2 0 1 1-2-2h2",
};

function icon(name: keyof typeof paths): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

function button(label: string, action: () => void, name?: keyof typeof paths, className = ""): HTMLButtonElement {
  const node = element("button", className);
  node.type = "button";
  node.title = label;
  node.setAttribute("aria-label", label);
  node.append(name ? icon(name) : document.createTextNode(label));
  node.addEventListener("click", action);
  return node;
}

let port: chrome.runtime.Port | undefined;
let state: PlayerView | undefined;
let overlayPlayback: OverlayState["overlayPlayback"];
let inPagePlayback: OverlayState["inPagePlayback"] = "off";
let pauseMinimized = false;
let closedVideoKey: string | undefined;
let smallVideo = false;
let page: OverlayState["page"];
let preview = false;
let failedArtwork: string | undefined;
let receivedAt = performance.now();
let isPlayerTab = false;
let ui: OverlayUi | undefined;
let reconnectDelay = 500;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let dragging = false;
let deferredLayout: DOMRect | undefined;
let deferredResult = false;
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const animations = new Map<Element, Animation>();
let localUiPending: OverlayUi | undefined;
let hasShown = false;
let displayedTrack = "";
let displayedPlaying: boolean | undefined;
let seekUntil = 0;
let siteHidden = false;
let tabHidden = false;
let playerVisible = false;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let menuTrigger: HTMLButtonElement | undefined;
let pendingVisibility: OverlayVisibilityRequest | undefined;
let undoHide: { scope: OverlayVisibilityScope; host?: string; undoToken?: string } | undefined;

function animateElement(node: HTMLElement | SVGElement, frames: Keyframe[], duration = motion.duration, delay = 0, easing = motion.easeOut): void {
  animations.get(node)?.cancel();
  animations.delete(node);
  if (typeof node.animate !== "function") return;
  const reduced = motionPreference.matches;
  const animation = node.animate(reduced ? frames.map(frame => ({ opacity: frame.opacity ?? 1 })) : frames,
    { duration: reduced ? Math.min(80, duration) : duration, delay: reduced ? 0 : delay, easing, fill: "backwards" });
  animations.set(node, animation);
  animation.onfinish = () => { if (animations.get(node) === animation) animations.delete(node); };
}

function cancelMotion(): void {
  for (const animation of animations.values()) animation.cancel();
  animations.clear();
  host.style.transform = "";
  player.style.transform = "";
  for (const node of root.querySelectorAll(".crossfade-old, .icon-old, .row-old")) node.remove();
}

motionPreference.addEventListener("change", () => {
  cancelMotion();
  if (dragging) paintDrag();
});

function send(message: object): boolean {
  try {
    if (!port) return false;
    port.postMessage(message);
    return true;
  } catch {
    scheduleReconnect();
    return false;
  }
}

function reportVisibility(): void {
  send({ type: "overlay-visibility", visible: document.visibilityState === "visible" && (!state || playerVisible) });
}

function command(cmd: "toggle" | "next" | "prev" | "like" | "seek", value?: number): void {
  if (cmd === "seek") {
    seekUntil = performance.now() + 1200;
    fill.classList.add("seeking");
    if (value !== undefined) updateProgress(value);
  }
  send({ type: "cmd", cmd, value });
}

function togglePlayback(): void {
  if (inPagePlayback !== "on" && !state?.playing && !state?.panelOpen && !overlayPlayback) {
    requestPanel(true);
    return;
  }
  if (pauseMinimized && overlayPlayback) {
    pauseMinimized = false;
    render();
  }
  command("toggle");
}

const player = element("section", "player");
player.hidden = true;
player.setAttribute("aria-label", "TC Jukebox ミニプレーヤー");
const header = element("div", "header");
header.append(icon("wave"), element("span", "", "TC Jukebox"), button("−", () => setMinimized(true)));
header.lastElementChild?.setAttribute("aria-label", "最小化");
const pauseMinimize = button("一時停止して最小化", () => {
  pauseMinimized = true;
  send({ type: "overlay-pause" });
  setMinimized(true);
}, undefined, "pause-minimize");
pauseMinimize.textContent = "⏸−";
header.insertBefore(pauseMinimize, header.lastElementChild);
const headerClose = button("閉じる", () => openCloseMenu(headerClose), undefined, "close");
headerClose.textContent = "×";
header.append(headerClose);
const body = element("div", "body");
const track = element("div", "track");
const art = element("div", "art");
const image = element("img");
image.alt = "";
image.referrerPolicy = "no-referrer";
image.addEventListener("error", () => { failedArtwork = image.getAttribute("src") ?? undefined; image.hidden = true; });
art.append(image);
const details = element("div", "details");
const pageLabel = element("div", "page-label");
const title = element("div", "title");
const artist = element("div", "artist");
const mixSource = element("div", "mix-source");
const likes = element("div", "likes");
details.append(pageLabel, title, artist, mixSource, likes);
const heart = button("いいね", () => {
  animateHeart(heart);
  if (preview) addPage(!page?.liked);
  else command("like");
}, "heart", "heart");
track.append(art, details, heart);
const pageRow = element("div", "page-row");
const pageSummary = element("span");
const rowAdd = button("＋ 追加", () => addPage());
const rowHeart = button("♡ いいね", () => { animateHeart(rowHeart); addPage(!page?.liked); });
pageRow.append(pageSummary, rowAdd, rowHeart);
const pageAdd = button("＋ 追加", () => addPage(), undefined, "add page-add");
const playlistPickerOptions = { notify: showResult, animate: (node: HTMLElement) => animateElement(node,
  [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }]) };
const playlistAdd = button("＋ プレイリストに追加", () => {
  const target = preview && page?.trackId ? { page: true as const, trackId: page.trackId }
    : state?.current ? [state.current.track] : undefined;
  if (target) void openPlaylistPicker(root, target, playlistPickerOptions);
}, undefined, "playlist-add");
const pagePlaylistAdd = button("＋ ページの曲をプレイリストに追加", () => {
  if (page?.trackId) void openPlaylistPicker(root, { page: true, trackId: page.trackId }, playlistPickerOptions);
}, undefined, "page-playlist-add");
const urlPlaylistAdd = button("＋ この曲をプレイリストに追加", () => {
  const trackId = playlistPageTrackId(location.href);
  if (trackId) void openPlaylistPicker(root, { page: true, trackId }, playlistPickerOptions);
}, undefined, "url-playlist-add");
const progress = element("div", "progress");
progress.tabIndex = 0;
progress.setAttribute("role", "slider");
progress.setAttribute("aria-label", "再生位置");
progress.setAttribute("aria-valuemin", "0");
const rail = element("div", "rail");
const fill = element("div", "fill");
rail.append(fill);
progress.append(rail);
progress.addEventListener("click", event => {
  if (!state?.duration) return;
  const bounds = progress.getBoundingClientRect();
  command("seek", Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * state.duration);
});
progress.addEventListener("keydown", event => {
  if (!state?.duration || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  let position = currentPosition() + (event.key === "ArrowLeft" ? -5 : 5);
  if (event.key === "Home") position = 0;
  if (event.key === "End") position = state.duration;
  command("seek", Math.max(0, Math.min(state.duration, position)));
});
const controls = element("div", "controls");
controls.setAttribute("role", "group");
controls.setAttribute("aria-label", "TC Jukebox の再生操作");
const toggle = button("再生", togglePlayback, "play", "toggle");
controls.append(button("前へ", () => command("prev"), "prev"), toggle, button("次へ", () => command("next"), "next"));
const volumeControl = createVolumeControl((cmd, value) => send({ type: "cmd", cmd, value }), { collapsible: true });
controls.append(volumeControl.element);
const notice = element("p", "notice", "再生タブをクリックして開始してください");
function requestPanel(play = false): void {
  const failed = () => showResult("サイドパネルを開けませんでした。ダッシュボードから開いてください。");
  try {
    void chrome.runtime.sendMessage({ type: "open-player-panel", ...(play ? { play: true } : {}) }).then(reply => {
      if (reply?.ok) return;
      if (play && typeof reply?.error === "string") showResult(reply.error);
      else failed();
    }, failed);
  } catch { failed(); }
}
const openPanel = button("サイドパネルで再生", () => requestPanel(), undefined, "open-panel");
const playHere = button("このタブで再生", () => send({ type: "overlay-play" }), undefined, "play-here");
const enableInPage = button("ページ内再生を有効にする", () => {
  void confirmInPagePlayback(root).then(accepted => {
    if (accepted) send({ type: "overlay-play", consent: true });
  });
}, undefined, "enable-in-page");
const empty = button("ダッシュボードで曲を追加", () => send({ type: "open-dashboard" }), undefined, "empty");
const result = element("p", "notice");
result.hidden = true;
result.setAttribute("role", "status");
const add = button("＋ この曲を追加", () => {
  showResult("追加しています…");
  send({ type: parseSpotifyUrl(location.href) ? "add-page-url" : "add-current" });
}, undefined, "add");
body.append(pageRow, track, pageAdd, playlistAdd, pagePlaylistAdd, progress, controls, notice, playHere, enableInPage, openPanel, empty, add, urlPlaylistAdd, result);
const footer = element("div", "footer");
const peers = element("span");
// 近くのピアの数は利用者には不要なので、開発者向けの情報を有効にしたときだけ出す
const peerInfo = element("span", "peer-info");
peerInfo.append(icon("people"), peers);
footer.append(peerInfo, button("ダッシュボードを開く", () => send({ type: "open-dashboard" }), "queue"));
const pill = element("div", "pill");
pill.tabIndex = 0;
pill.setAttribute("role", "button");
pill.setAttribute("aria-label", "ミニプレーヤーを展開");
const pillToggle = button("再生", togglePlayback, "play");
pillToggle.addEventListener("click", event => event.stopPropagation());
const pillTitle = element("span", "pill-title");
const pillClose = button("閉じる", () => openCloseMenu(pillClose), undefined, "pill-close");
pillClose.textContent = "×";
pillClose.addEventListener("click", event => event.stopPropagation());
const pillVolume = createVolumeControl((cmd, value) => send({ type: "cmd", cmd, value }), { iconOnly: true });
pill.append(pillToggle, pillTitle, pillVolume.element, pillClose);
pill.addEventListener("click", () => setMinimized(false));
pill.addEventListener("keydown", event => {
  if (event.target !== pill || !ui) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    setMinimized(false);
    return;
  }
  const movement: Record<string, [number, number]> = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
  const delta = movement[event.key];
  if (!delta) return;
  event.preventDefault();
  ui = { ...ui, x: ui.x + delta[0], y: ui.y + delta[1] };
  positionHost(false, true);
  saveUi();
});
const videoRegion = element("div", "overlay-video");
videoRegion.hidden = true;
const video = createOverlayVideo(videoRegion, key => {
  send({ type: "overlay-unavailable", key });
  render();
});
const videoActions = element("div", "video-actions");
videoActions.hidden = true;
const videoNotice = element("p", "video-notice");
videoNotice.setAttribute("aria-live", "polite");
const videoPanel = button("サイドパネルで再生", () => requestPanel(), undefined, "video-panel");
const videoResume = button("▶ 続きから再生", togglePlayback, undefined, "video-resume");
videoActions.append(videoNotice, videoPanel, videoResume);
player.append(header, pill, videoRegion, videoActions, body, footer);
const dragShield = element("div", "drag-shield");
dragShield.hidden = true;
dragShield.setAttribute("aria-hidden", "true");
const closeMenu = element("div", "close-menu");
closeMenu.id = "close-menu";
closeMenu.hidden = true;
closeMenu.setAttribute("role", "menu");
closeMenu.setAttribute("aria-label", "ミニプレーヤーを閉じる範囲");
for (const [scope, label] of [["tab", "このタブで閉じる"], ["site", "このサイトでは表示しない"], ["all", "すべてのサイトで表示しない"]] as const) {
  const choice = button(label, () => hideOverlay(scope));
  choice.setAttribute("role", "menuitem");
  closeMenu.append(choice);
}
for (const trigger of [headerClose, pillClose]) {
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-controls", closeMenu.id);
  trigger.setAttribute("aria-expanded", "false");
}
const closeToast = element("div", "close-toast");
closeToast.hidden = true;
closeToast.setAttribute("role", "status");
const toastText = element("span", "", "ミニプレーヤーを閉じました");
const undoButton = button("元に戻す", undoOverlayHide);
closeToast.append(toastText, undoButton);
root.append(player, dragShield, closeMenu, closeToast);
document.documentElement.append(host);

function openCloseMenu(trigger: HTMLButtonElement): void {
  if (pendingVisibility) return;
  if (!closeMenu.hidden && menuTrigger === trigger) { closeCloseMenu(true); return; }
  closeCloseMenu();
  menuTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  closeMenu.hidden = false;
  const bounds = trigger.getBoundingClientRect();
  const videoBounds = videoRegion.hidden ? undefined : videoRegion.getBoundingClientRect();
  const menuWidth = closeMenu.offsetWidth;
  const menuHeight = closeMenu.offsetHeight;
  let left = bounds.right - menuWidth;
  let top = bounds.bottom + 6;
  if (videoBounds) {
    if (videoBounds.left >= menuWidth + 18) left = videoBounds.left - menuWidth - 6;
    else if (innerWidth - videoBounds.right >= menuWidth + 18) left = videoBounds.right + 6;
    else if (videoBounds.top >= menuHeight + 18) top = videoBounds.top - menuHeight - 6;
    else top = videoBounds.bottom + 6;
  }
  closeMenu.style.left = `${Math.max(12, Math.min(innerWidth - menuWidth - 12, left))}px`;
  closeMenu.style.top = `${Math.max(12, Math.min(innerHeight - menuHeight - 12, top))}px`;
  closeMenu.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  animateElement(closeMenu, [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "translateY(0)" }], motion.fast);
}

function closeCloseMenu(restoreFocus = false): void {
  closeMenu.hidden = true;
  menuTrigger?.setAttribute("aria-expanded", "false");
  if (restoreFocus) menuTrigger?.focus({ preventScroll: true });
  menuTrigger = undefined;
}

root.addEventListener("keydown", rawEvent => {
  const event = rawEvent as KeyboardEvent;
  if (closeMenu.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeCloseMenu(true);
    return;
  }
  const items = [...closeMenu.querySelectorAll<HTMLButtonElement>("button")];
  const index = items.indexOf(root.activeElement as HTMLButtonElement);
  let next = index;
  if (event.key === "ArrowDown") next = (index + 1) % items.length;
  else if (event.key === "ArrowUp") next = (index + items.length - 1) % items.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = items.length - 1;
  else return;
  event.preventDefault();
  event.stopPropagation();
  items[next]?.focus();
});
root.addEventListener("pointerdown", event => {
  const target = event.target as Node;
  if (!closeMenu.contains(target) && !headerClose.contains(target) && !pillClose.contains(target)) closeCloseMenu();
});
closeMenu.addEventListener("focusout", event => {
  if (!closeMenu.contains(event.relatedTarget as Node | null)) closeCloseMenu();
});
document.addEventListener("pointerdown", event => {
  if (!event.composedPath().includes(host)) closeCloseMenu();
});

function hideOverlay(scope: OverlayVisibilityScope): void {
  if (pendingVisibility) return;
  closeCloseMenu();
  if (gesture) finishDrag();
  closeVideo();
  requestVisibility({ type: "overlay-hide", scope });
  render();
}

function showCloseToast(operation: NonNullable<typeof undoHide>): void {
  if (toastTimer) clearTimeout(toastTimer);
  undoHide = operation;
  toastText.textContent = "ミニプレーヤーを閉じました";
  undoButton.hidden = false;
  undoButton.disabled = false;
  closeToast.hidden = false;
  host.style.setProperty("display", "block", "important");
  animateElement(closeToast, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }], motion.fast);
  toastTimer = setTimeout(dismissCloseToast, 4000);
}

function dismissCloseToast(): void {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = undefined;
  closeToast.hidden = true;
  undoHide = undefined;
  if (player.hidden) host.style.setProperty("display", "none", "important");
}

function undoOverlayHide(): void {
  if (!undoHide || pendingVisibility) return;
  undoButton.disabled = true;
  requestVisibility({ type: "overlay-unhide", scope: undoHide.scope, ...(undoHide.scope === "site" && undoHide.host ? { host: undoHide.host } : {}), ...(undoHide.undoToken ? { undoToken: undoHide.undoToken } : {}) });
}

function requestVisibility(message: OverlayVisibilityRequest): void {
  pendingVisibility = message;
  if (!send(message)) failVisibility();
}

function failVisibility(error = "ミニプレーヤーの表示設定を変更できませんでした。"): void {
  if (!pendingVisibility) return;
  const { type } = pendingVisibility;
  pendingVisibility = undefined;
  if (type === "overlay-hide") {
    render();
    showResult(error);
  } else {
    undoButton.disabled = false;
    toastText.textContent = error;
  }
}

function updateVisibility(visible: boolean): void {
  if (visible === playerVisible) {
    host.style.setProperty("display", visible || !player.hidden || !closeToast.hidden ? "block" : "none", "important");
    return;
  }
  playerVisible = visible;
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = undefined;
  if (visible) {
    animations.get(player)?.cancel();
    animations.delete(player);
    player.hidden = false;
    player.removeAttribute("inert");
    host.style.setProperty("display", "block", "important");
    hasShown = false;
    return;
  }
  closeCloseMenu();
  if (gesture) finishDrag();
  player.setAttribute("inert", "");
  animateElement(player, [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.94)" }]);
  const finish = () => {
    if (playerVisible) return;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = undefined;
    player.hidden = true;
    if (closeToast.hidden) host.style.setProperty("display", "none", "important");
  };
  const animation = animations.get(player);
  if (animation) animation.onfinish = () => { animations.delete(player); finish(); };
  hideTimer = setTimeout(finish, motionPreference.matches ? 80 : motion.duration);
}

function currentPosition(): number {
  if (!state) return 0;
  const elapsed = state.playing ? (performance.now() - receivedAt) / 1000 : 0;
  return Math.max(0, Math.min(state.duration || state.position, state.position + elapsed));
}

function saveUi(): void {
  if (ui) {
    localUiPending = { ...ui };
    send({ type: "overlay-ui", overlayUi: { ...ui } });
  }
}

function positionHost(save = false, smooth = false, correctionOrigin?: { x: number; y: number }): void {
  if (!ui) return;
  const visual = animations.has(host) ? host.getBoundingClientRect() : undefined;
  const oldX = correctionOrigin?.x ?? visual?.left ?? (Number.parseFloat(host.style.left) || 0);
  const oldY = correctionOrigin?.y ?? visual?.top ?? (Number.parseFloat(host.style.top) || 0);
  const bounds = player.getBoundingClientRect();
  const width = player.offsetWidth || bounds.width;
  const height = player.offsetHeight || bounds.height;
  const x = Math.max(12, Math.min(Math.max(12, innerWidth - width - 12), ui.x));
  const y = Math.max(12, Math.min(Math.max(12, innerHeight - height - 12), ui.y));
  const changed = x !== ui.x || y !== ui.y;
  animations.get(host)?.cancel();
  animations.delete(host);
  ui = { ...ui, x, y };
  host.style.setProperty("left", `${x}px`, "important");
  host.style.setProperty("top", `${y}px`, "important");
  if (smooth && (oldX !== x || oldY !== y)) {
    animateElement(host, [{ transform: `translate3d(${oldX - x}px, ${oldY - y}px, 0)` }, { transform: "translate3d(0, 0, 0)" }], motion.slow);
  }
  if (save && changed) saveUi();
}

function setMinimized(minimized: boolean): void {
  if (!ui || ui.minimized === minimized) return;
  if (gesture) finishDrag();
  const first = player.getBoundingClientRect();
  const previousWidth = player.offsetWidth || first.width;
  const previousHeight = player.offsetHeight || first.height;
  const bottom = ui.y + previousHeight / 2 > innerHeight / 2;
  const right = ui.x + previousWidth / 2 > innerWidth / 2;
  animations.get(player)?.cancel();
  animations.delete(player);
  ui = { ...ui, minimized };
  if (!minimized) pauseMinimized = false;
  player.classList.toggle("minimized", minimized);
  renderVideo();
  const last = player.getBoundingClientRect();
  ui = { ...ui, x: ui.x + (right ? previousWidth - last.width : 0), y: ui.y + (bottom ? previousHeight - last.height : 0) };
  positionHost(false, true, { x: right ? first.right - last.width : first.left, y: bottom ? first.bottom - last.height : first.top });
  flipPlayer(first, right, bottom);
  if (!minimized) {
    for (const content of [header, body, footer]) animateElement(content, [{ opacity: 0 }, { opacity: 1 }], 160, 60);
    header.querySelector<HTMLButtonElement>('[aria-label="最小化"]')?.focus({ preventScroll: true });
  } else pill.focus({ preventScroll: true });
  saveUi();
}

function flipPlayer(first: DOMRect, right = false, bottom = false): void {
  animations.get(player)?.cancel();
  animations.delete(player);
  if (!videoRegion.hidden) {
    animateElement(player, [{ opacity: .8 }, { opacity: 1 }], motion.duration, 0, motion.easeInOut);
    return;
  }
  const last = player.getBoundingClientRect();
  player.style.transformOrigin = `${right ? "right" : "left"} ${bottom ? "bottom" : "top"}`;
  const scaleX = last.width ? first.width / last.width : 1;
  const scaleY = last.height ? first.height / last.height : 1;
  animateElement(player, [{ transform: `scale(${scaleX * .92}, ${scaleY * .92})`, opacity: .7 }, { transform: "scale(1, 1)", opacity: 1 }], motion.duration, 0, motion.easeInOut);
}

function animateHeart(node: HTMLElement): void {
  animateElement(node, [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(1.25)", opacity: 1, offset: .45 }, { transform: "scale(1)", opacity: 1 }]);
}

function showResult(text: string): void {
  if (gesture) {
    deferredLayout ??= player.getBoundingClientRect();
    result.textContent = text;
    deferredResult = true;
    return;
  }
  const first = player.getBoundingClientRect();
  result.textContent = text;
  result.hidden = false;
  animateElement(result, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }]);
  positionHost(true, true);
  flipPlayer(first);
}

function fadeOld(node: HTMLElement | SVGElement): void {
  node.setAttribute("aria-hidden", "true");
  animateElement(node, [{ opacity: 1 }, { opacity: 0 }], 160);
  const animation = animations.get(node);
  if (animation) animation.onfinish = () => { animations.delete(node); node.remove(); };
  else node.remove();
}

function isWatchPage(): boolean {
  const url = new URL(location.href);
  return url.hostname === "www.youtube.com" && url.pathname === "/watch" && /^[\w-]{11}$/.test(url.searchParams.get("v") || "");
}

function addPage(liked?: boolean): void {
  showResult("更新しています…");
  send(liked === undefined ? { type: "add-page" } : { type: "add-page", liked });
}

function closeVideo(): void {
  if (overlayPlayback && closedVideoKey !== overlayPlayback.key) {
    if (send({ type: "overlay-close" })) closedVideoKey = overlayPlayback.key;
  }
  video.clear();
}

function fitsVideo(): boolean {
  return innerWidth >= (ui?.minimized ? 234 : 274) && innerHeight >= 280;
}

function renderVideo(): void {
  const fits = fitsVideo();
  const owner = overlayPlayback?.key !== closedVideoKey ? overlayPlayback : undefined;
  const unavailable = video.failed(owner);
  const tooSmall = Boolean(owner && !unavailable && !fits);
  if (tooSmall && !smallVideo) send({ type: "overlay-pause" });
  smallVideo = tooSmall;
  const visible = !ui?.minimized || !pauseMinimized;
  video.render(owner, fits && visible);
  const resume = Boolean(owner && !unavailable && fits && visible && state?.needsGesture);
  videoActions.hidden = !(unavailable || tooSmall || resume);
  videoNotice.hidden = videoPanel.hidden = !(unavailable || tooSmall);
  videoNotice.textContent = unavailable ? "このページでは再生できません。" : "動画を表示できる幅または高さが足りません。";
  videoResume.hidden = !resume;
  pauseMinimize.hidden = !owner || unavailable || tooSmall;
  player.classList.toggle("has-video", !videoRegion.hidden);
  playHere.hidden = inPagePlayback !== "on" || Boolean(owner) || isPlayerTab || !!state?.panelOpen;
  playHere.disabled = !fits;
  enableInPage.hidden = inPagePlayback === "on" || Boolean(owner) || isPlayerTab || !!state?.panelOpen;
  enableInPage.disabled = !fits;
  openPanel.hidden = unavailable || tooSmall;
}

function render(): void {
  volumeControl.update(state?.volume, state?.muted);
  pillVolume.update(state?.volume, state?.muted);
  if (!state) return;
  const first = player.getBoundingClientRect();
  const wasVisible = playerVisible;
  const visible = state.overlayEnabled && !siteHidden && !tabHidden && pendingVisibility?.type !== "overlay-hide";
  if (!visible) closeVideo();
  updateVisibility(visible);
  if (!wasVisible && visible) reportVisibility();
  if (!visible) return;
  const current = state.current;
  const visiblePage = isPlayerTab ? undefined : page;
  preview = !!visiblePage && !state.playing && !overlayPlayback;
  track.hidden = !current && !preview;
  progress.hidden = !current || preview;
  controls.hidden = !current;
  empty.hidden = !!current || preview;
  notice.hidden = !state.needsGesture || preview || Boolean(overlayPlayback);
  notice.textContent = state.output === "embed" ? "サイドパネルの ▶ 再生を押してください"
    : state.output === "overlay" ? "再生中のタブで ▶ 続きから再生を押してください" : "再生タブをクリックして開始してください";
  const displayed = preview ? visiblePage : current?.track;
  const trackKey = JSON.stringify([displayed?.title, displayed?.artist, displayed?.artwork]);
  const trackChanged = displayedTrack !== trackKey;
  const oldTitle = title.textContent || "";
  const oldImage = trackChanged && !image.hidden && image.hasAttribute("src") ? image.cloneNode(true) as HTMLImageElement : undefined;
  const rowWasHidden = pageRow.hidden;
  const labelWasHidden = pageLabel.hidden;
  const oldPageLabel = !labelWasHidden ? pageLabel.cloneNode(true) as HTMLElement : undefined;
  const oldRow = !rowWasHidden ? pageRow.cloneNode(true) as HTMLElement : undefined;
  const rowBounds = pageRow.getBoundingClientRect();
  title.textContent = displayed?.title || "";
  title.title = displayed?.title || "";
  artist.textContent = displayed?.artist || "";
  mixSource.textContent = state.sourceName ?? "";
  mixSource.title = mixSource.textContent;
  mixSource.hidden = preview || !current || !state.sourceName;
  const siteLabel = visiblePage ? `${visiblePage.site} で${visiblePage.playing ? "再生中" : "一時停止中"}` : "";
  pageLabel.textContent = siteLabel;
  pageLabel.hidden = !preview;
  pageRow.hidden = !visiblePage || preview;
  pageSummary.textContent = visiblePage ? `${siteLabel}: ${visiblePage.title} — ${visiblePage.artist}` : "";
  pageSummary.title = pageSummary.textContent;
  pageAdd.hidden = !preview;
  playlistAdd.hidden = preview ? !visiblePage?.trackId : !current;
  pagePlaylistAdd.hidden = !visiblePage?.trackId || preview;
  for (const addButton of [pageAdd, rowAdd]) {
    addButton.textContent = visiblePage?.inLibrary ? "追加済み" : "＋ 追加";
    addButton.disabled = !!visiblePage?.inLibrary;
  }
  rowHeart.textContent = visiblePage?.liked ? "♥ いいね" : "♡ いいね";
  rowHeart.setAttribute("aria-pressed", String(!!visiblePage?.liked));
  rowHeart.setAttribute("aria-label", visiblePage?.liked ? "いいねを解除" : "いいね");
  likes.textContent = `${current?.likedBy || 0}人のピアがいいね`;
  likes.hidden = preview || !current?.likedBy;
  const liked = preview ? visiblePage?.liked : current?.liked;
  heart.replaceChildren(preview ? document.createTextNode(liked ? "♥ いいね" : "♡ いいね") : icon("heart"));
  heart.setAttribute("aria-pressed", String(!!liked));
  heart.setAttribute("aria-label", liked ? "いいねを解除" : "いいね");
  heart.firstElementChild?.setAttribute("fill", liked ? "currentColor" : "none");
  const artwork = sanitizeArtwork(displayed?.artwork);
  image.hidden = !artwork || artwork === failedArtwork;
  if (artwork && image.getAttribute("src") !== artwork) {
    failedArtwork = undefined;
    image.src = artwork;
    image.hidden = false;
  }
  if (trackChanged && displayedTrack) {
    for (const previous of root.querySelectorAll(".crossfade-old")) { animations.get(previous)?.cancel(); animations.delete(previous); previous.remove(); }
    if (oldImage) { oldImage.classList.add("crossfade-old"); art.append(oldImage); fadeOld(oldImage); }
    if (oldTitle) {
      const outgoing = element("span", "crossfade-old title", oldTitle);
      outgoing.style.top = `${title.offsetTop}px`;
      outgoing.style.bottom = "auto";
      details.append(outgoing);
      fadeOld(outgoing);
    }
    animateElement(image, [{ opacity: 0 }, { opacity: 1 }], 160);
    // The outgoing title overlays the incoming text while their opacity changes.
    const incoming = element("span", "", displayed?.title || "");
    title.replaceChildren(incoming);
    animateElement(incoming, [{ opacity: 0 }, { opacity: 1 }], 160);
  }
  displayedTrack = trackKey;
  const label = state.playing ? "一時停止" : "再生";
  for (const control of [toggle, pillToggle]) {
    if (displayedPlaying !== state.playing) {
      const previous = control.firstElementChild as SVGSVGElement | null;
      const next = icon(state.playing ? "pause" : "play");
      control.replaceChildren(next);
      if (displayedPlaying !== undefined && previous) {
        previous.classList.add("icon-old");
        control.append(previous);
        fadeOld(previous);
        animateElement(next, [{ opacity: 0 }, { opacity: 1 }], motion.fast);
      }
    }
    control.title = label;
    control.setAttribute("aria-label", label);
  }
  displayedPlaying = state.playing;
  pillToggle.disabled = !current;
  pillTitle.textContent = displayed?.title || "ダッシュボードで曲を追加";
  peerInfo.hidden = state.showDeveloperInfo !== true;
  peers.textContent = state.network === "online" ? `近くのピア：${state.nearbyPeers}人` : state.network === "connecting" ? "接続中…" : "オフライン";
  const spotify = parseSpotifyUrl(location.href);
  const urlTrackId = playlistPageTrackId(location.href);
  urlPlaylistAdd.hidden = isPlayerTab || !urlTrackId || visiblePage?.trackId === urlTrackId;
  add.hidden = isPlayerTab || (!isWatchPage() && !spotify);
  const addLabel = spotify?.type === "album" ? "＋ このアルバムを追加"
    : spotify?.type === "playlist" ? "＋ このプレイリストを追加" : "＋ この曲を追加";
  add.textContent = addLabel;
  add.title = addLabel;
  add.setAttribute("aria-label", addLabel);
  player.classList.toggle("minimized", ui?.minimized || false);
  renderVideo();
  if (!ui) {
    const bounds = player.getBoundingClientRect();
    ui = { x: innerWidth - bounds.width - 16, y: innerHeight - bounds.height - 16, minimized: false };
  }
  if (!gesture) positionHost(false, wasVisible);
  if (!hasShown) {
    hasShown = true;
    animateElement(player, [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "translateY(0)" }]);
  } else if (wasVisible && (rowWasHidden !== pageRow.hidden || labelWasHidden !== pageLabel.hidden)) {
    if (gesture) deferredLayout ??= first;
    else flipPlayer(first, ui.x + first.width / 2 > innerWidth / 2, ui.y + first.height / 2 > innerHeight / 2);
    if (labelWasHidden && !pageLabel.hidden) animateElement(pageLabel, [{ opacity: 0 }, { opacity: 1 }]);
    if (!labelWasHidden && pageLabel.hidden && oldPageLabel) {
      oldPageLabel.classList.add("crossfade-old");
      oldPageLabel.style.bottom = "auto";
      details.append(oldPageLabel);
      fadeOld(oldPageLabel);
    }
    if (!pageRow.hidden) animateElement(pageRow, [{ opacity: 0 }, { opacity: 1 }]);
    else if (oldRow) {
      oldRow.classList.add("row-old");
      oldRow.setAttribute("inert", "");
      for (const focusable of oldRow.querySelectorAll<HTMLElement>("a[href], area[href], button, input, select, textarea, iframe, object, embed, [tabindex], [contenteditable]")) {
        focusable.tabIndex = -1;
      }
      Object.assign(oldRow.style, { position: "absolute", left: `${rowBounds.left - first.left}px`, top: `${rowBounds.top - first.top}px`, width: `${rowBounds.width}px`, pointerEvents: "none" });
      player.append(oldRow);
      fadeOld(oldRow);
    }
  }
}

let gesture: { target: HTMLElement; pointerId: number; startX: number; startY: number; originX: number; originY: number; x: number; y: number } | undefined;
let dragFrame = 0;
let suppressClick = false;

function paintDrag(): void {
  dragFrame = 0;
  if (!gesture || !ui || !dragging) return;
  if (motionPreference.matches) {
    host.style.setProperty("left", `${ui.x}px`, "important");
    host.style.setProperty("top", `${ui.y}px`, "important");
    host.style.transform = "";
  } else {
    host.style.setProperty("left", `${gesture.originX}px`, "important");
    host.style.setProperty("top", `${gesture.originY}px`, "important");
    host.style.transform = `translate3d(${gesture.x - gesture.startX}px, ${gesture.y - gesture.startY}px, 0)`;
  }
  host.style.willChange = motionPreference.matches ? "" : "transform";
  dragShield.style.left = `${-ui.x}px`;
  dragShield.style.top = `${-ui.y}px`;
}

function moveDrag(event: PointerEvent): void {
  if (!gesture || event.pointerId !== gesture.pointerId || !ui) return;
  gesture.x = event.clientX;
  gesture.y = event.clientY;
  const x = event.clientX - gesture.startX;
  const y = event.clientY - gesture.startY;
  if (!dragging && Math.hypot(x, y) < 4) return;
  if (!dragging) {
    dragging = true;
    suppressClick = true;
    cancelMotion();
    player.classList.add("dragging");
    // Cover embedded frames so Chromium keeps routing the captured gesture to this page.
    dragShield.hidden = false;
    dragShield.style.left = `${-ui.x}px`;
    dragShield.style.top = `${-ui.y}px`;
    if (!motionPreference.matches) host.style.willChange = "transform";
  }
  ui = { ...ui, x: gesture.originX + x, y: gesture.originY + y };
  if (!videoRegion.hidden) {
    ui.x = Math.max(12, Math.min(Math.max(12, innerWidth - player.offsetWidth - 12), ui.x));
    ui.y = Math.max(12, Math.min(Math.max(12, innerHeight - player.offsetHeight - 12), ui.y));
    gesture.x = gesture.startX + ui.x - gesture.originX;
    gesture.y = gesture.startY + ui.y - gesture.originY;
  }
  if (!dragFrame) dragFrame = requestAnimationFrame(paintDrag);
}

function finishDrag(event?: PointerEvent): void {
  if (!gesture || (event && event.pointerId !== gesture.pointerId)) return;
  if (event?.type === "pointerup") moveDrag(event);
  const ended = gesture;
  gesture = undefined;
  if (dragFrame) cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  const moved = dragging;
  const pendingLayout = deferredLayout;
  deferredLayout = undefined;
  dragging = false;
  player.classList.remove("dragging");
  dragShield.hidden = true;
  host.style.willChange = "";
  host.style.transform = "";
  if (deferredResult) {
    deferredResult = false;
    result.hidden = false;
    animateElement(result, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }]);
  }
  if ((moved || pendingLayout) && ui) {
    host.style.setProperty("left", `${ui.x}px`, "important");
    host.style.setProperty("top", `${ui.y}px`, "important");
    positionHost(!moved, true);
    if (pendingLayout) flipPlayer(pendingLayout);
    if (moved) saveUi();
  }
  if (ended.target.hasPointerCapture?.(ended.pointerId)) ended.target.releasePointerCapture(ended.pointerId);
  if (moved) setTimeout(() => { suppressClick = false; }, 0);
}

for (const handle of [header, pill]) {
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || gesture || !ui || (event.target as Element).closest(".volume-control, input") || pillClose.contains(event.target as Node) || (handle === header && (event.target as Element).closest("button"))) return;
    if (animations.has(host)) {
      const visual = host.getBoundingClientRect();
      animations.get(host)?.cancel();
      animations.delete(host);
      ui = { ...ui, x: visual.left, y: visual.top };
      host.style.setProperty("left", `${ui.x}px`, "important");
      host.style.setProperty("top", `${ui.y}px`, "important");
    }
    const captureTarget = handle === pill ? (event.target as Element).closest("button") ?? handle : handle;
    gesture = { target: captureTarget, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originX: ui.x, originY: ui.y, x: event.clientX, y: event.clientY };
    suppressClick = false;
    captureTarget.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", moveDrag);
  handle.addEventListener("pointerup", finishDrag);
  handle.addEventListener("pointercancel", finishDrag);
  handle.addEventListener("lostpointercapture", finishDrag);
  handle.addEventListener("click", event => {
    if (!suppressClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClick = false;
  }, true);
}
window.addEventListener("resize", () => {
  if (gesture) finishDrag();
  if (playerVisible) renderVideo();
  positionHost(true, true);
});
document.addEventListener("yt-navigate-finish", render);
window.addEventListener("popstate", render);
window.addEventListener("pageshow", event => {
  if (!event.persisted) return;
  dismissCloseToast();
  // A restored document must receive the current tab state before becoming visible.
  state = undefined;
  updateVisibility(false);
  player.hidden = true;
  host.style.setProperty("display", "none", "important");
  const previous = port;
  port = undefined;
  previous?.disconnect?.();
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  connect();
});
window.addEventListener("pagehide", () => video.clear());
// Content scripts have an isolated history object, so observe the shared URL for SPA navigation.
{
  let previousUrl = location.href;
  setInterval(() => {
    if (location.href === previousUrl) return;
    previousUrl = location.href;
    render();
  }, 500);
}

function validUi(value: unknown): value is OverlayUi {
  if (!value || typeof value !== "object") return false;
  const candidate = value as OverlayUi;
  return Number.isFinite(candidate.x) && Number.isFinite(candidate.y) && typeof candidate.minimized === "boolean";
}

function receive(message: OverlayOutbound): void {
  if (message.type === "overlay-visibility-result") {
    if (!pendingVisibility || message.request !== pendingVisibility.type || message.scope !== pendingVisibility.scope) return;
    if (!message.ok) {
      failVisibility(message.error);
      return;
    }
    pendingVisibility = undefined;
    const hidden = message.request === "overlay-hide";
    if (message.changed || hidden) {
      if (message.scope === "tab") tabHidden = hidden;
      else if (message.scope === "site") siteHidden = hidden;
      else if (state) state = { ...state, overlayEnabled: !hidden };
    }
    if (hidden && message.changed) showCloseToast({ scope: message.scope, host: message.host, undoToken: message.undoToken });
    else dismissCloseToast();
    render();
    return;
  }
  if (message.type === "overlay-result") {
    showResult(message.ok ? "ライブラリを更新しました" : message.error);
    return;
  }
  if (message.type !== "state" || !message.state) return;
  state = message.state;
  inPagePlayback = message.inPagePlayback ?? "off";
  if (overlayPlayback?.key !== message.overlayPlayback?.key) {
    pauseMinimized = false;
    closedVideoKey = undefined;
  }
  // A queued playing event can arrive after pause. Reopen the video only on a new request.
  if (overlayPlayback?.playRequest !== message.overlayPlayback?.playRequest) pauseMinimized = false;
  overlayPlayback = message.overlayPlayback;
  siteHidden = message.siteHidden || false;
  tabHidden = message.tabHidden || false;
  page = message.page;
  receivedAt = performance.now();
  isPlayerTab = message.isPlayerTab || false;
  acceptUi(message.overlayUi);
  render();
}

function acceptUi(value: unknown): void {
  if (gesture) return;
  if (localUiPending) {
    if (!validUi(value) || value.x !== localUiPending.x || value.y !== localUiPending.y || value.minimized !== localUiPending.minimized) return;
    localUiPending = undefined;
  }
  ui = validUi(value) ? { ...value } : ui;
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    connect();
  }, reconnectDelay);
  reconnectDelay = Math.min(10000, reconnectDelay * 2);
}

function connect(): void {
  try {
    if (!chrome.runtime.id) return;
    const connection = chrome.runtime.connect({ name: "overlay" });
    port = connection;
    reportVisibility();
    if (localUiPending) send({ type: "overlay-ui", overlayUi: { ...localUiPending } });
    connection.onMessage.addListener((message: OverlayOutbound) => {
      if (port !== connection) return;
      reconnectDelay = 500;
      receive(message);
    });
    connection.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port !== connection) return;
      port = undefined;
      overlayPlayback = undefined;
      video.clear();
      failVisibility();
      scheduleReconnect();
    });
  } catch { scheduleReconnect(); }
}

function updateProgress(position: number): void {
  fill.style.transform = `scaleX(${state && state.duration > 0 ? position / state.duration : 0})`;
  progress.setAttribute("aria-valuemax", String(state?.duration || 0));
  progress.setAttribute("aria-valuenow", String(Math.floor(position)));
}

function animate(): void {
  if (playerVisible && state && !document.hidden) {
    const position = currentPosition();
    fill.classList.toggle("seeking", performance.now() < seekUntil || !state.playing);
    updateProgress(position);
  }
}
connect();
document.addEventListener("visibilitychange", reportVisibility);
setInterval(animate, 1000);
animate();
