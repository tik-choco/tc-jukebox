import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { Check, Heart, ListMusic, Minus, Pause, Play, Plus, SkipBack, SkipForward, Users, X, type IconNode } from "lucide";
import { createIcon } from "../shared/icons";
import uiCss from "../shared/ui.css?raw";
import { installTheme } from "../shared/theme-runtime";
import { overlayThemeCss } from "../shared/overlay-theme-css";
import brandCss from "../shared/brand.css?raw";
import { createBrandLogo } from "../shared/brand";
import { fixedRem } from "../shared/fixed-rem";
import { sanitizeArtwork } from "../core/protocol";
import type { OverlayInbound, OverlayOutbound, OverlayState, OverlayVisibilityRequest, PlayerView,
  PageMediaCommand, PageMediaReply, PageMediaState } from "../shared/messages";
import { parseSpotifyUrl } from "../shared/spotify-url";
import type { OverlayUi } from "../shared/storage";
import { createVolumeControl, volumeControlStyles } from "../shared/volume-control";
import { openPlaylistPicker } from "../shared/playlist-picker";
import { createSnackbar } from "../shared/snackbar";
import { pagePlaybackVideoKey, playlistPageTrackId } from "../shared/playlist-page";
import { localPageArtwork } from "../shared/page-artwork";
import { playerTrackArtist } from "../shared/ai-songs";
import { createArtworkLighting } from "../shared/artwork-lighting";
import { createPlaybackModes } from "../shared/player-controls";
import { isYoutubeAd } from "./playback";
import { animateIcon, animateLike, bindSliderMotion, rubberBand, setOdometer, springValue } from "../shared/motion";

const motion = {
  easeOut: "cubic-bezier(0.05, 0.7, 0.1, 1)",
  easeInOut: "cubic-bezier(0.2, 0, 0, 1)",
  fast: 100,
  fade: 150,
  duration: 200,
  slow: 300,
  stagger: 50,
};

// カスタム要素名にすると、ページ側が先に同名の要素を登録して ElementInternals.shadowRoot から閉じた Shadow DOM に触れられるため、ふつうの div を使う。
const lifecycle = new AbortController();
let stopped = false;
// A build-time owner marker avoids exposing the extension ID to the page.
const hostOwner = "b7c0de54a12893f6";
const host = document.createElement("div");
host.style.setProperty("visibility", "hidden", "important");
// Theme attributes and generated colors live on an element inside the closed shadow root, so the page cannot read or rewrite them through the host.
const themeRoot = document.createElement("div");
themeRoot.className = "theme-root";
themeRoot.lang = localizedLanguage();
const theme = installTheme(themeRoot, false);
void theme.ready.then(() => { if (!stopped) host.style.removeProperty("visibility"); });
host.dataset.tcJukeboxPlayer = Math.random().toString(36).slice(2);
for (const previous of document.querySelectorAll(`div[data-tc-jukebox-player][data-tc-jukebox-owner="${hostOwner}"]`)) {
  if (previous !== host) previous.remove();
}
// Inline declarations protect the host box from page-wide element rules.
for (const [property, value] of Object.entries({ position: "fixed", "z-index": "2147483646", margin: "0", padding: "0", border: "0", background: "transparent", "box-shadow": "none", width: "auto", height: "auto", "min-width": "0", "min-height": "0", "max-width": "none", "max-height": "none", overflow: "visible" })) {
  host.style.setProperty(property, value, "important");
}
const root = host.attachShadow({ mode: "closed" });
// Publish ownership only after the closed shadow root was successfully attached.
host.dataset.tcJukeboxOwner = hostOwner;
const style = new CSSStyleSheet();
style.replaceSync(fixedRem(`
  :host { all: initial; position: fixed; z-index: 2147483646; display: none; }
  ${overlayThemeCss(uiCss)}
  .theme-root { display: contents; }
  ${brandCss}
  :where(.player, .snackbar, .playlist-picker) { direction: ltr; }
  * { box-sizing: border-box; }
  ${volumeControlStyles}
  .progress { position: relative; }
  .seek-thumb-layer { position: absolute; inset: 0 -12px; padding-inline: 12px; display: flex; align-items: center; overflow: clip; pointer-events: none; }
  .seek-thumb-track { width: 100%; transition: transform 1s linear; }
  .progress:has(.fill.seeking) .seek-thumb-track { transition: none; }
  .seek-thumb { display: block; width: 10px; height: 10px; margin-left: -5px; border-radius: var(--shape-full); background: var(--glass-on-action); transform: translateX(var(--motion-thumb-offset, 0px)) scale(var(--motion-thumb-scale, 1)); }
  @media (prefers-reduced-motion: reduce) { .seek-thumb { transform: none; } }
  .player { width: min(318px, calc(100vw - 32px)); max-height: calc(100vh - 24px); color: var(--glass-on-surface); --glass-surface: var(--color-surface-container-high); border: 1px solid var(--color-outline-variant); border-radius: var(--shape-large); font: var(--type-body-medium); overflow: auto; }
  button { appearance: none; display: inline-flex; align-items: center; justify-content: center; border: 0; background: transparent; color: inherit; font: inherit; padding: 6px; cursor: pointer; border-radius: var(--shape-full); }
  button { position: relative; min-width: var(--target-size); min-height: var(--target-size); font: var(--type-label-large); }
  button.filled { background: var(--color-primary); color: var(--color-on-primary); }
  button.filled:where(:enabled) { border: var(--theme-filled-border, 0); }
  button:focus-visible, .progress:focus-visible { outline: 2px solid var(--color-focus); outline-offset: -3px; }
  button:is(.filled, .toggle):focus-visible, .pill > button:first-child:focus-visible { outline-color: var(--color-on-primary); }
  .player button:disabled { color: var(--glass-on-surface-variant); cursor: default; }
  .player button:not(.text):disabled { background: color-mix(in srgb, var(--color-on-surface) var(--state-disabled-container), transparent); }
  .header { display: flex; align-items: center; gap: var(--space-controls); padding: 12px 12px 10px; font: var(--type-title-medium); cursor: grab; touch-action: none; user-select: none; }
  .header h2 { flex: 1; min-inline-size: 0; margin: 0; font: inherit; }
  .header button { width: var(--target-size); height: var(--target-size); padding: 0; }
  .body { padding: 0 13px; }
  .track { display: flex; align-items: center; gap: .75rem; margin: 2px 0 14px; }
  .art { position: relative; flex: 0 0 64px; height: 64px; border-radius: var(--shape-small); background: var(--color-primary-container); overflow: hidden; }
  .art img { width: 100%; height: 100%; object-fit: cover; }
  .details { position: relative; min-width: 0; flex: 1; }
  .title { position: relative; font: var(--type-title-medium); font-weight: var(--weight-bold); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .artist { color: var(--glass-on-surface-variant); font: var(--type-body-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .likes { color: var(--glass-on-surface-variant); font: var(--type-body-medium); font-variant-numeric: tabular-nums; }
  .heart { color: var(--glass-on-action); padding: 3px; }
  .page-label { color: var(--glass-on-action); font: var(--type-body-small); margin-bottom: 3px; }
  .mix-source { color: var(--glass-on-action); font: var(--type-body-small); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .page-row { display: flex; align-items: center; gap: .75rem; margin-bottom: 10px; font: var(--type-body-small); }
  .page-row > span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .page-row button { flex-shrink: 0; padding: 4px; color: var(--glass-on-action); }
  .progress { height: var(--target-size); width: 100%; cursor: pointer; display: flex; align-items: center; touch-action: none; }
  .progress[aria-disabled="true"] { cursor: default; }
  .progress-time { color: var(--glass-on-surface-variant); text-align: right; font: var(--type-body-small); font-variant-numeric: tabular-nums; }
  .rail { width: 100%; height: 4px; border-radius: var(--shape-full); background: var(--glass-progress-rail); overflow: hidden; }
  .theme-root:not([data-theme="neon"]) .rail { outline: 1px solid var(--glass-outline); }
  .fill { height: 100%; width: 100%; transform: scaleX(0); transform-origin: left; background: var(--glass-on-action); border-radius: inherit; transition: transform 1s linear; }
  .fill.seeking { transition: none; }
  .controls { display: flex; flex-wrap: wrap; gap: .75rem; justify-content: center; align-items: center; padding: 9px 0 21px; }
  .controls button:not(.playback-button) { width: 34px; height: 34px; }
  .footer { margin: 0 13px; padding: 13px 0 15px; border-top: 1px solid var(--color-outline-variant); display: flex; align-items: center; gap: 8px; font-weight: 600; }
  .footer .peer-info { flex: 1; display: inline-flex; align-items: center; gap: 8px; }
  .footer .peer-info[hidden] { display: none; }
  .footer .peer-info > svg { color: var(--color-success); }
  .footer .peer-info span { flex: 1; }
  .footer > button:only-of-type { margin-left: auto; }
  .footer button { padding: 3px; }
  .open-tab { font: var(--type-body-small); color: var(--glass-on-action); display: flex; margin: 0 auto 10px; }
  .notice { color: var(--glass-on-surface-variant); font: var(--type-body-small); margin: 0 0 12px; }
  .add-result { display: flex; align-items: center; gap: 6px; }
  .add-result button { color: var(--glass-on-action); }
  .empty, .add, .playlist-add, .page-playlist-add, .url-playlist-add { display: flex; width: 100%; color: var(--glass-on-action); border: 1px solid var(--color-outline-variant); margin: 8px 0 14px; padding: 9px; }
  .pill { display: none; align-items: center; gap: 7px; padding: 7px 10px; cursor: grab; touch-action: none; user-select: none; }
  .pill > button:first-child { flex-shrink: 0; }
  .pill button:disabled { pointer-events: none; }
  .pill-title { display: block; flex: 1; min-width: var(--target-size); padding: 0 4px; border-radius: var(--shape-small); cursor: inherit; font: inherit; text-align: start; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pill .pill-close { width: var(--target-size); height: var(--target-size); background: transparent; color: inherit; font-size: 1.125rem; opacity: 0; transition: opacity var(--duration-short-2) var(--ease-emphasized-decelerate); }
  .pill:hover .pill-close, .pill:focus-within .pill-close { opacity: 1; }
  .close-toast { position: fixed; right: 16px; bottom: 16px; max-width: calc(100vw - 32px); padding: 8px 12px; display: flex; align-items: center; gap: 8px; z-index: 3; }
  .close-toast button { flex-shrink: 0; }
  .close-toast .snackbar-message { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  .completion-snackbar .snackbar-message { white-space: normal; overflow-wrap: anywhere; }
  .close-toast:not([hidden]) ~ .completion-snackbar { inset-block: max(1rem, env(safe-area-inset-top)) auto; }
  @media (any-hover: none), (pointer: coarse) { .pill .pill-close { opacity: 1; } }
  .player.minimized { border-radius: var(--shape-full); }
  .minimized .header, .minimized .body, .minimized .footer { display: none; }
  .minimized .pill { display: flex; }
  .dragging .header, .dragging .pill { cursor: grabbing; }
  .player.dragging { --glass-blur: 12px; }
  .crossfade-old { position: absolute; inset: 0; pointer-events: none; }
  .drag-shield { position: absolute; width: 100vw; height: 100vh; z-index: 1; background: transparent; cursor: grabbing; touch-action: none; }
  @media (prefers-reduced-motion: reduce) {
    .player button { transition: none; }
    .fill { transition: none; }
  }
  @media (pointer: coarse) { button, .progress { min-width: 48px; min-height: 48px; } .controls { flex-wrap: wrap; } .pill { flex-wrap: wrap; } }
  [hidden] { display: none !important; }
`));
root.adoptedStyleSheets = [style];
root.append(themeRoot);

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(label: string, action: () => void, icon?: IconNode, className = "text"): HTMLButtonElement {
  const node = element("button", `state-layer motion-press ${className}`);
  node.type = "button";
  node.title = label;
  node.setAttribute("aria-label", label);
  node.append(icon ? createIcon(icon) : document.createTextNode(label));
  node.addEventListener("click", action, { signal: lifecycle.signal });
  return node;
}

function setButtonLabel(button: HTMLButtonElement, label: string, icon: IconNode): void {
  if (button.textContent !== label) button.replaceChildren(createIcon(icon), label);
  button.classList.add("icon-label");
  button.title = label;
  button.setAttribute("aria-label", label);
}

let port: chrome.runtime.Port | undefined;
let detachPort: (() => void) | undefined;
let state: PlayerView | undefined;
let page: OverlayState["page"];
let latestPage: OverlayState["page"];
let libraryUrlKey = "";
let urlInLibrary = false;
let addedKey = "";
type AddMessage = Extract<OverlayInbound, { type: "add-current" | "add-page" | "add-page-url" }>;
type AddTarget = { message: AddMessage; key: string; fromPage: boolean };
let addRequestId = 0;
let pendingAdd: (AddTarget & { requestId: number }) | undefined;
let retryAdd: AddTarget | undefined;
const addTimeoutMs = 10000;
let addTimer: ReturnType<typeof setTimeout> | undefined;
let addContext = "";
let pageInitialized = false;
let pagePaused = false;
let pageUpdateTimer: ReturnType<typeof setTimeout> | undefined;
let preview = false;
let failedArtwork: string | undefined;
let receivedAt = performance.now();
let isPlayerTab = false;
let ui: OverlayUi | undefined;
let reconnectDelay = 500;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let dragging = false;
let deferredLayout: DOMRect | undefined;
let deferredResult: string | undefined;
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const animations = new Map<Element, Animation>();
const hostSpring = springValue([0, 0], ([x, y]) => {
  host.style.transform = x || y ? `translate3d(${x}px, ${y}px, 0)` : "";
}, { element: host });
let uiRequestId = 0;
let localUiPending: Extract<OverlayInbound, { type: "overlay-ui" }> | undefined;
let hasShown = false;
let displayedTrack = "";
let displayedPlaying: boolean | undefined;
let seekUntil = 0;
let siteHidden = false;
let tabHidden = false;
let playerVisible = false;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let suppressClickTimer: ReturnType<typeof setTimeout> | undefined;
let navigationTimer: ReturnType<typeof setInterval> | undefined;
let progressTimer: ReturnType<typeof setInterval> | undefined;
let pendingVisibility: OverlayVisibilityRequest | undefined;

function animateElement(node: HTMLElement | SVGElement, frames: Keyframe[], duration = motion.duration, delay = 0, easing = motion.easeOut): void {
  if (stopped) return;
  animations.get(node)?.cancel();
  animations.delete(node);
  if (typeof node.animate !== "function") return;
  if (motionPreference.matches) return;
  const animation = node.animate(frames,
    { duration, delay, easing, fill: "backwards" });
  animations.set(node, animation);
  void animation.finished?.catch(() => {});
  animation.onfinish = () => { if (animations.get(node) === animation) animations.delete(node); };
}

function cancelMotion(): void {
  for (const animation of animations.values()) animation.cancel();
  animations.clear();
  hostSpring.set([0, 0]);
  player.style.transform = "";
  for (const node of root.querySelectorAll(".crossfade-old, .row-old")) node.remove();
}

motionPreference.addEventListener("change", () => {
  cancelMotion();
  if (dragging) {
    if (dragFrame) cancelAnimationFrame(dragFrame);
    paintDrag();
  }
}, { signal: lifecycle.signal });

function send(message: OverlayInbound): boolean {
  if (stopped) return false;
  try {
    if (!port) return false;
    port.postMessage(message);
    return true;
  } catch {
    scheduleReconnect();
    return false;
  }
}

function command(cmd: "toggle" | "next" | "prev" | "like" | "seek" | "repeat" | "shuffle", value?: number): void {
  if (preview) return;
  if ((playbackRequested || state?.preparing) && ["toggle", "next", "prev", "seek"].includes(cmd)) return;
  if (state?.preview && !["toggle", "seek"].includes(cmd)) return;
  if (cmd === "seek") {
    seekUntil = performance.now() + 1200;
    fill.classList.add("seeking");
    if (value !== undefined) updateProgress(value);
  }
  send({ type: "cmd", cmd, value });
}

function togglePlayback(): void {
  if (playbackRequested || state?.preparing) return;
  if (preview) {
    if (page?.remote) {
      if (page.media?.available) sendPageCommand(page.media.playing ? "pause" : "play");
      return;
    }
    const media = previewMedia();
    if (!media) { refreshPagePlayback(); return; }
    if (mediaPlaying(media)) media.pause();
    else void media.play().catch(() => {
      if (previewMedia() === media) showResult(t("overlayCouldNotPlayTheTrackOnThisPage"));
    });
    refreshPagePlayback();
    return;
  }
  if (state?.playing || state?.preview) command("toggle");
  else requestPlayback();
}

function sendPageCommand(cmd: "play" | "pause" | "seek" | "focus", value?: number): void {
  if (!preview || !page?.remote || !page.pageTarget || pageKey(page) !== pageKey(latestPage)) return;
  if (!send({ type: "page-command", pageTarget: page.pageTarget, cmd, ...(value === undefined ? {} : { value }) })) {
    showResult(t("overlayCouldNotControlTheSourceTab"));
  }
}

const player = element("section", "player glass");
const updateLighting = createArtworkLighting(player, lifecycle.signal);
player.hidden = true;
player.setAttribute("aria-label", t("overlayTCJukeboxMiniPlayer"));
const header = element("div", "header");
const heading = element("h2");
heading.append(createBrandLogo("mark", themeRoot));
const minimizeButton = button(t("overlayMinimize"), () => setMinimized(true), Minus);
header.append(heading, minimizeButton);
const headerClose = button(t("overlayCloseInThisTab"), hideOverlay, X, "close");
header.append(headerClose);
const body = element("div", "body");
const track = element("div", "track");
const art = element("div", "art");
const image = element("img");
image.alt = "";
image.referrerPolicy = "no-referrer";
image.addEventListener("error", () => { failedArtwork = image.getAttribute("src") ?? undefined; image.hidden = true; updateLighting(undefined); }, { signal: lifecycle.signal });
art.append(image);
const details = element("div", "details");
const pageLabel = element("div", "page-label");
const title = element("div", "title");
const artist = element("div", "artist");
const mixSource = element("div", "mix-source");
const likes = element("div", "likes");
details.append(pageLabel, title, artist, mixSource, likes);
const heart = button(t("friendsLiked"), () => {
  if (preview) addPage(!page?.liked);
  else command("like");
}, Heart, "heart");
track.append(art, details, heart);
const pageRow = element("div", "page-row");
const pageSummary = element("span");
const rowAdd = button(t("overlayAdd"), () => addPage(), Plus);
const rowHeart = button(t("friendsLiked"), () => addPage(!page?.liked), Heart, "text icon-label");
rowHeart.append(t("friendsLiked"));
pageRow.append(pageSummary, rowAdd, rowHeart);
const pageAdd = button(t("popupAddTrack"), () => addPage(), Plus, "add page-add");
const playlistPickerOptions = { notify: showResult, nameInAddResult: true, addTimeoutMs, animate: (node: HTMLElement) => animateElement(node,
  [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }]) };
const playlistAdd = button(t("overlayAddThisTrackToAPlaylist"), () => {
  if (preview && (!pageForCurrentUrl(page) || pageKey(page) !== pageKey(latestPage))) return;
  const target = preview && page?.trackId ? { page: true as const, trackId: page.trackId, ...(page.pageTarget ? { pageTarget: page.pageTarget } : {}) }
    : state?.current ? [state.current.track] : undefined;
  if (target) void openPlaylistPicker(themeRoot, target, playlistPickerOptions);
}, Plus, "playlist-add icon-label");
const pagePlaylistAdd = button(t("overlayAddThePageSTrackToAPlaylist"), () => {
  if (!pageForCurrentUrl(page) || pageKey(page) !== pageKey(latestPage)) return;
  if (page?.trackId) void openPlaylistPicker(themeRoot, { page: true, trackId: page.trackId, ...(page.pageTarget ? { pageTarget: page.pageTarget } : {}) }, playlistPickerOptions);
}, Plus, "page-playlist-add icon-label");
const urlPlaylistAdd = button(t("overlayAddThisTrackToAPlaylist"), () => {
  const trackId = playlistPageTrackId(location.href);
  if (trackId) void openPlaylistPicker(themeRoot, { page: true, trackId }, playlistPickerOptions);
}, Plus, "url-playlist-add icon-label");
playlistAdd.append(t("overlayAddThisTrackToAPlaylist"));
pagePlaylistAdd.append(t("overlayAddThePageSTrackToAPlaylist"));
const progress = element("div", "progress");
progress.tabIndex = 0;
progress.setAttribute("role", "slider");
progress.setAttribute("aria-label", t("overlayPlaybackPosition"));
progress.setAttribute("aria-valuemin", "0");
const rail = element("div", "rail");
const fill = element("div", "fill");
const progressTime = element("div", "progress-time");
progressTime.hidden = true;
rail.append(fill);
const seekThumbLayer = element("span", "seek-thumb-layer");
seekThumbLayer.setAttribute("aria-hidden", "true");
const seekThumbTrack = element("span", "seek-thumb-track");
seekThumbTrack.append(element("span", "seek-thumb"));
seekThumbLayer.append(seekThumbTrack);
progress.append(rail, seekThumbLayer);
const destroySeekMotion = bindSliderMotion(progress);
progress.addEventListener("click", event => {
  const target = progressTarget();
  if (!target) return;
  const bounds = progress.getBoundingClientRect();
  if (bounds.width <= 0) return;
  target.seek(Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * target.duration);
}, { signal: lifecycle.signal });
progress.addEventListener("keydown", event => {
  const target = progressTarget();
  if (!target || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  let position = target.position + (event.key === "ArrowLeft" ? -5 : 5);
  if (event.key === "Home") position = 0;
  if (event.key === "End") position = target.duration;
  target.seek(Math.max(0, Math.min(target.duration, position)));
}, { signal: lifecycle.signal });
const controls = element("div", "controls");
controls.setAttribute("role", "group");
controls.setAttribute("aria-label", t("overlayTCJukeboxPlaybackControls"));
const toggle = button(t("dashboardPlay"), togglePlayback, Play, "toggle filled playback-button playback-button--primary");
const previous = button(t("popupPrevious"), () => command("prev"), SkipBack, "tonal playback-button");
const next = button(t("popupNext"), () => command("next"), SkipForward, "tonal playback-button");
controls.append(previous, toggle, next);
const volumeControl = createVolumeControl((cmd, value) => { if (!preview) send({ type: "cmd", cmd, value }); }, { collapsible: true });
controls.append(volumeControl.element);
const playbackModes = createPlaybackModes((cmd, value) => { if (!preview) send({ type: "cmd", cmd, value }); });
controls.append(playbackModes.element);
const notice = element("p", "notice");
notice.id = "playback-notice";
notice.setAttribute("aria-live", "polite");
for (const control of [previous, toggle, next, progress]) control.setAttribute("aria-describedby", notice.id);
let playbackRequested = false;
function requestPlayback(): void {
  if (playbackRequested || state?.preparing) return;
  playbackRequested = true;
  render();
  void chrome.runtime.sendMessage({ target: "background", type: "start-playback", playbackTarget: state?.playbackTarget }).then(reply => {
    if (!reply?.ok) showResult(reply ? formatAppError(reply, "overlayCouldNotStartPlayback") : t("overlayCouldNotStartPlayback"));
  }).catch(() => showResult(t("overlayCouldNotStartPlayback"))).finally(() => {
    playbackRequested = false;
    render();
  });
}
const openPlayerTab = button(t("popupOpenPlayerTab"), () => {
  void chrome.runtime.sendMessage({ target: "background", type: "open-player-tab" }).then(reply => {
    if (!reply?.ok) showResult(reply ? formatAppError(reply, "overlayCouldNotOpenThePlayerTab") : t("overlayCouldNotOpenThePlayerTab"));
  }).catch(() => showResult(t("overlayCouldNotOpenThePlayerTab")));
}, undefined, "open-tab");
const joinListening = button(t("listenTapToJoin"), requestPlayback, undefined, "open-tab");
joinListening.hidden = true;
const openSourceTab = button(t("popupOpenSourceTab"), () => sendPageCommand("focus"), undefined, "open-tab source-tab");
const empty = button(t("overlayAddTracksInTheDashboard"), () => send({ type: "open-dashboard" }), undefined, "empty");
const addFeedback = element("div", "notice add-result");
const result = element("span");
const retry = button(t("globalConnectionRetry"), () => {
  if (retryAdd && sameAddTarget(retryAdd)) requestAdd(retryAdd.message, retryAdd.key, retryAdd.fromPage);
});
addFeedback.append(result, retry);
addFeedback.hidden = true;
const completion = createSnackbar();
const add = button(t("popupAddTrack"), () => {
  discardNavigatedPage();
  if (usesPageAdd() && latestPage && !latestPage.remote) { addPage(); return; }
  requestAdd({ type: parseSpotifyUrl(location.href) ? "add-page-url" : "add-current" }, urlAddKey(), false);
}, Plus, "add");
const consentNotice = element("p", "consent-notice", t("overlayCompleteSetupBeforeUsingNetworkFeatures"));
const welcome = button(t("popupGettingStarted"), () => send({ type: "open-dashboard", welcome: true }));
consentNotice.append(welcome);
consentNotice.hidden = true;
body.append(consentNotice, pageRow, track, pageAdd, playlistAdd, pagePlaylistAdd, progress, progressTime, controls, notice, joinListening, openSourceTab, openPlayerTab, empty, add, urlPlaylistAdd, addFeedback);
const footer = element("div", "footer");
const peers = element("span");
// 近くのピアの数は利用者には不要なので、開発者向けの情報を有効にしたときだけ出す
const peerInfo = element("span", "peer-info");
peerInfo.append(createIcon(Users), peers);
footer.append(peerInfo, button(t("popupOpenDashboard"), () => send({ type: "open-dashboard" }), ListMusic));
const pill = element("div", "pill");
const pillToggle = button(t("dashboardPlay"), togglePlayback, Play, "filled playback-button playback-button--primary");
pillToggle.addEventListener("click", event => event.stopPropagation(), { signal: lifecycle.signal });
const pillTitle = element("button", "pill-title");
pillTitle.type = "button";
pillTitle.setAttribute("aria-label", t("overlayExpandMiniPlayer"));
const pillTrackTitle = element("span");
pillTrackTitle.id = "minimized-track-title";
pillTitle.append(pillTrackTitle);
pillToggle.setAttribute("aria-describedby", pillTrackTitle.id);
const pillClose = button(t("overlayCloseInThisTab"), hideOverlay, X, "pill-close");
pillClose.addEventListener("click", event => event.stopPropagation(), { signal: lifecycle.signal });
const pillVolume = createVolumeControl((cmd, value) => { if (!preview) send({ type: "cmd", cmd, value }); }, { iconOnly: true });
pill.append(pillToggle, pillTitle, pillVolume.element, pillClose);
pill.addEventListener("click", () => setMinimized(false), { signal: lifecycle.signal });
pillTitle.addEventListener("keydown", event => {
  if (!ui) return;
  const movement: Record<string, [number, number]> = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
  const delta = movement[event.key];
  if (!delta) return;
  event.preventDefault();
  ui = { ...ui, x: ui.x + delta[0], y: ui.y + delta[1] };
  positionHost(false, true);
  saveUi();
}, { signal: lifecycle.signal });
player.append(header, pill, body, footer);
const dragShield = element("div", "drag-shield");
dragShield.hidden = true;
dragShield.setAttribute("aria-hidden", "true");
const closeToast = element("div", "close-toast glass snackbar");
closeToast.hidden = true;
closeToast.setAttribute("role", "status");
closeToast.setAttribute("aria-live", "polite");
const closeMessage = t("overlayMiniPlayerClosedUseTheExtensionIconTo");
const toastText = element("span", "snackbar-message", closeMessage);
const undoButton = button(t("overlayUndo"), undoOverlayHide);
closeToast.append(toastText, undoButton);
themeRoot.append(player, dragShield, closeToast, completion.element);
document.documentElement.append(host);

function hideOverlay(): void {
  if (pendingVisibility) return;
  if (gesture) finishDrag();
  requestVisibility({ type: "overlay-hide", scope: "tab" });
  render();
}

function showCloseToast(): void {
  if (toastTimer) clearTimeout(toastTimer);
  toastText.textContent = closeMessage;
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
  if (player.hidden) host.style.setProperty("display", "none", "important");
}

function undoOverlayHide(): void {
  if (closeToast.hidden || pendingVisibility) return;
  undoButton.disabled = true;
  requestVisibility({ type: "overlay-unhide", scope: "tab" });
}

function requestVisibility(message: OverlayVisibilityRequest): void {
  pendingVisibility = message;
  if (!send(message)) failVisibility();
}

function failVisibility(error = t("overlayCouldNotChangeMiniPlayerVisibility")): void {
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
  if (motionPreference.matches) finish();
  else hideTimer = setTimeout(finish, motion.duration);
}

function currentPosition(): number {
  if (!state) return 0;
  const elapsed = state.playing ? (performance.now() - receivedAt) / 1000 : 0;
  return Math.max(0, Math.min(state.duration || state.position, state.position + elapsed));
}

function previewMedia(): HTMLMediaElement | undefined {
  // Resolve again on every action: SPA navigation, replacement media and ads
  // can change the target between a state update and a click.
  if (!preview || !state || !playerVisible || isPlayerTab || pagePaused || page?.remote
    || !pageForCurrentUrl(page) || pageKey(page) !== pageKey(latestPage)) return;
  return pageMedia();
}

function pageMedia(): HTMLMediaElement | undefined {
  let media: HTMLMediaElement | undefined;
  if (location.hostname === "www.youtube.com" || location.hostname === "music.youtube.com") {
    const player = document.querySelector("#movie_player") ?? document.querySelector(".html5-video-player");
    if (player && isYoutubeAd(player.classList)) return;
    const candidates = player?.querySelectorAll<HTMLVideoElement>("video") ?? document.querySelectorAll<HTMLVideoElement>("video.html5-main-video");
    media = player?.querySelector<HTMLVideoElement>("video.html5-main-video") ?? (candidates.length === 1 ? candidates[0] : undefined);
    const mediaPlayer = media?.closest("#movie_player, .html5-video-player");
    if (mediaPlayer && isYoutubeAd(mediaPlayer.classList)) return;
  } else {
    // Avoid guessing which song owns the Media Session when there are several
    // possible sources, or reaching into another document/embedded player.
    const candidates = document.querySelectorAll<HTMLMediaElement>("video, audio");
    if (candidates.length === 1) media = candidates[0];
  }
  // HAVE_METADATA (1) or later; don't operate an unloaded element.
  return media && media.readyState >= 1 && !media.error ? media : undefined;
}

function mediaPlaying(media: HTMLMediaElement): boolean {
  return !media.paused && !media.ended;
}

function mediaDuration(media: HTMLMediaElement | undefined): number {
  return media && Number.isFinite(media.duration) && media.duration > 0 && Number.isFinite(media.currentTime)
    ? media.duration : 0;
}

function seekMedia(media: HTMLMediaElement, position: number): boolean {
  const ranges = media.seekable;
  let closest: number | undefined;
  for (let i = 0; i < ranges.length; i++) {
    const candidate = Math.max(ranges.start(i), Math.min(ranges.end(i), position));
    if (closest === undefined || Math.abs(candidate - position) < Math.abs(closest - position)) closest = candidate;
  }
  if (closest === undefined) return false;
  try { media.currentTime = closest; return true; } catch { return false; }
}

function remotePosition(): number {
  const media = page?.media;
  if (!media?.available) return 0;
  const elapsed = media.playing ? Math.max(0, (Date.now() - media.sampledAt) / 1000) * media.rate : 0;
  return Math.max(0, Math.min(media.duration, media.position + elapsed));
}

function progressTarget(): { position: number; duration: number; seek: (position: number) => void } | undefined {
  if (progress.hidden) return;
  if (preview) {
    if (page?.remote) {
      const media = page.media;
      if (!media?.available || !media.duration || !media.seekable) return;
      return { position: remotePosition(), duration: media.duration, seek: position => sendPageCommand("seek", position) };
    }
    const media = previewMedia();
    const duration = mediaDuration(media);
    if (!media || !duration || !media.seekable.length) return;
    return { position: media.currentTime, duration, seek(position) {
      // A finite-duration stream may have a limited seekable window.
      seekMedia(media, position);
      refreshPagePlayback();
    } };
  }
  if (state?.duration) return { position: currentPosition(), duration: state.duration, seek: position => command("seek", position) };
}

function saveUi(): void {
  if (ui) {
    localUiPending = { type: "overlay-ui", overlayUi: { ...ui }, requestId: ++uiRequestId };
    send(localUiPending);
  }
}

function positionHost(save = false, smooth = false, correctionOrigin?: { x: number; y: number }, velocity: number[] = []): void {
  if (!ui) return;
  const visual = animations.has(host) || hostSpring.value.some(value => value !== 0) ? host.getBoundingClientRect() : undefined;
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
  hostSpring.set([0, 0]);
  ui = { ...ui, x, y };
  host.style.setProperty("left", `${x}px`, "important");
  host.style.setProperty("top", `${y}px`, "important");
  if (smooth && (oldX !== x || oldY !== y || velocity.some(value => value !== 0))) {
    hostSpring.set([oldX - x, oldY - y]);
    hostSpring.to([0, 0], velocity);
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
  player.classList.toggle("minimized", minimized);
  const last = player.getBoundingClientRect();
  ui = { ...ui, x: ui.x + (right ? previousWidth - last.width : 0), y: ui.y + (bottom ? previousHeight - last.height : 0) };
  positionHost(false, true, { x: right ? first.right - last.width : first.left, y: bottom ? first.bottom - last.height : first.top });
  flipPlayer(first, right, bottom);
  if (!minimized) {
    for (const content of [header, body, footer]) animateElement(content, [{ opacity: 0 }, { opacity: 1 }], motion.fade, motion.stagger);
    minimizeButton.focus({ preventScroll: true });
  } else pillTitle.focus({ preventScroll: true });
  saveUi();
}

function flipPlayer(first: DOMRect, right = false, bottom = false): void {
  animations.get(player)?.cancel();
  animations.delete(player);
  const last = player.getBoundingClientRect();
  player.style.transformOrigin = `${right ? "right" : "left"} ${bottom ? "bottom" : "top"}`;
  const scaleX = last.width ? first.width / last.width : 1;
  const scaleY = last.height ? first.height / last.height : 1;
  animateElement(player, [{ transform: `scale(${scaleX * .92}, ${scaleY * .92})`, opacity: .7 }, { transform: "scale(1, 1)", opacity: 1 }], motion.duration, 0, motion.easeInOut);
}

function paintResult(text: string): void {
  completion.show(text);
  animateElement(completion.element, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }]);
}

function showResult(text: string): void {
  if (stopped) return;
  // Dragging can transform the host into the fixed snackbar's containing block.
  if (gesture) deferredResult = text;
  else paintResult(text);
}

function fadeOld(node: HTMLElement | SVGElement): void {
  node.setAttribute("aria-hidden", "true");
  animateElement(node, [{ opacity: 1 }, { opacity: 0 }], motion.fade);
  const animation = animations.get(node);
  if (animation) animation.onfinish = () => { animations.delete(node); node.remove(); };
  else node.remove();
}

function isWatchPage(): boolean {
  const url = new URL(location.href);
  return url.hostname === "www.youtube.com" && url.pathname === "/watch" && /^[\w-]{11}$/.test(url.searchParams.get("v") || "");
}

function addPage(liked?: boolean): void {
  if (!pageForCurrentUrl(page) || pageKey(page) !== pageKey(latestPage)) return;
  requestAdd({ type: "add-page", ...(liked === undefined ? {} : { liked }), ...(page?.pageTarget ? { pageTarget: page.pageTarget } : {}) }, pageKey(page), true);
}

function urlAddKey(): string {
  return playlistPageTrackId(location.href) ?? location.href;
}

function usesPageAdd(): boolean {
  const spotify = parseSpotifyUrl(location.href);
  return spotify?.type !== "album" && spotify?.type !== "playlist";
}

function sameAddTarget({ key, fromPage }: AddTarget): boolean {
  return !isPlayerTab && key === (fromPage ? pageKey(pageForCurrentUrl(latestPage)) : urlAddKey());
}

function requestAdd(message: AddMessage, key: string, fromPage: boolean): void {
  if (pendingAdd) return;
  const requestId = ++addRequestId;
  pendingAdd = { requestId, key, fromPage, message };
  retryAdd = undefined;
  render();
  addTimer = setTimeout(() => finishAdd(false), addTimeoutMs);
  if (!send({ ...message, requestId })) finishAdd(false);
}

function finishAdd(ok: boolean, alreadyAdded = false): void {
  const target = pendingAdd;
  if (!target) return;
  pendingAdd = undefined;
  clearTimeout(addTimer);
  addTimer = undefined;
  if (sameAddTarget(target)) {
    if (ok) addedKey = target.key;
    else retryAdd = target;
  }
  render();
  showResult(ok ? alreadyAdded ? t("overlayAlreadyAdded") : t("overlayAdded") : t("playlistPickerAddTimedOut"));
}

const likeTargets = new WeakMap<HTMLButtonElement, string | undefined>();
function paintLike(control: HTMLButtonElement, liked: boolean, target: string | undefined, visible: boolean): void {
  const changed = target && likeTargets.get(control) === target && control.getAttribute("aria-pressed") === String(!liked);
  likeTargets.set(control, target);
  control.setAttribute("aria-pressed", String(liked));
  control.setAttribute("aria-label", liked ? t("popupUnlike") : t("friendsLiked"));
  control.firstElementChild?.setAttribute("fill", liked ? "currentColor" : "none");
  if (changed && visible && !player.hidden && !ui?.minimized) animateLike(control, liked);
}

function render(): void {
  if (stopped) return;
  discardNavigatedPage();
  const context = usesPageAdd() && page ? `page:${pageKey(page)}` : `url:${urlAddKey()}`;
  if (addContext !== context) {
    addContext = context;
    addedKey = "";
  }
  if (retryAdd && !sameAddTarget(retryAdd)) retryAdd = undefined;
  volumeControl.update(state?.volume, state?.muted);
  pillVolume.update(state?.volume, state?.muted);
  if (!state) return;
  const first = player.getBoundingClientRect();
  const wasVisible = playerVisible;
  const musicSite = ["www.youtube.com", "open.spotify.com", "music.youtube.com", "music.apple.com", "soundcloud.com", "music.amazon.co.jp", "music.amazon.com"].includes(location.hostname);
  const visible = (musicSite || state.allSitesEnabled !== false) && state.overlayEnabled && !siteHidden && !tabHidden && pendingVisibility?.type !== "overlay-hide";
  updateVisibility(visible);
  if (!visible) { updateLighting(undefined); return; }
  consentNotice.hidden = !state.consentPending;
  const current = state.current;
  const globalPreview = state.preview;
  const preparing = state.preparing === true || playbackRequested && state.playbackTarget === "tab" && !current?.track.localAudioId;
  const visiblePage = isPlayerTab || page?.remote && (state.playing || preparing || globalPreview) ? undefined : page;
  const wasPagePreview = preview;
  preview = !globalPreview && !!visiblePage && !state.playing && !preparing;
  if (wasPagePreview !== preview) seekUntil = 0;
  track.hidden = !current && !preview && !globalPreview;
  controls.hidden = !current && !globalPreview && !preview;
  controls.setAttribute("aria-label", preview ? t("overlayPagePlaybackControls") : t("overlayTCJukeboxPlaybackControls"));
  previous.hidden = next.hidden = preview;
  volumeControl.element.hidden = pillVolume.element.hidden = playbackModes.element.hidden = preview;
  empty.hidden = !!current || preview || !!globalPreview;
  notice.classList.toggle("motion-tide", preparing || globalPreview?.loading === true);
  notice.hidden = !preparing && (!state.needsGesture || preview) && !globalPreview;
  openPlayerTab.hidden = !state.playerTabOpen;
  joinListening.hidden = !state.listenBlocked || preparing || preview;
  notice.textContent = preparing ? t("dashboardPreparingYouTube") : globalPreview ? globalPreview.loading ? t("popupPreviewLoading") : t("overlaySkippingTracksIsUnavailableDuringPreviews") : state.listenBlocked ? t("listenBlocked") : state.output === "local" ? t("overlayPressPlay") : state.output === "embed" ? t("overlayPressPlayInTheSidePanel")
    : t("overlayOpenThePlayerTabAndPressPlay");
  const displayed = globalPreview ? { title: globalPreview.title, artist: t("popupPreviewHint"), artwork: undefined } : preview ? visiblePage : current?.track;
  const trackKey = JSON.stringify([globalPreview ? undefined : preview ? pageKey(visiblePage) : current?.track.id,
    displayed?.title, displayed?.artist, displayed?.artwork]);
  const trackChanged = displayedTrack !== trackKey;
  const oldTitle = title.textContent || "";
  const oldImage = trackChanged && !image.hidden && image.hasAttribute("src") ? image.cloneNode(true) as HTMLImageElement : undefined;
  const rowWasHidden = pageRow.hidden;
  const labelWasHidden = pageLabel.hidden;
  const oldPageLabel = !isPlayerTab && !labelWasHidden ? pageLabel.cloneNode(true) as HTMLElement : undefined;
  const oldRow = !isPlayerTab && !rowWasHidden ? pageRow.cloneNode(true) as HTMLElement : undefined;
  const rowBounds = pageRow.getBoundingClientRect();
  title.textContent = displayed?.title || "";
  title.title = displayed?.title || "";
  artist.textContent = displayed ? playerTrackArtist(displayed) : "";
  mixSource.textContent = state.sourceName ?? "";
  mixSource.title = mixSource.textContent;
  mixSource.hidden = !!globalPreview || preview || !current || !state.sourceName;
  const siteLabel = visiblePage ? pagePlaybackLabel(visiblePage, visiblePage.playing) : "";
  pageLabel.textContent = siteLabel;
  pageLabel.hidden = !preview;
  pageRow.hidden = !visiblePage || preview;
  pageSummary.textContent = visiblePage ? `${siteLabel}: ${visiblePage.title} — ${visiblePage.artist}` : "";
  pageSummary.title = pageSummary.textContent;
  pageAdd.hidden = !preview;
  openSourceTab.hidden = !(preview && visiblePage?.remote);
  playlistAdd.hidden = !!globalPreview || (preview ? !visiblePage?.trackId : !current);
  pagePlaylistAdd.hidden = !visiblePage?.trackId || preview;
  for (const addButton of [pageAdd, rowAdd]) {
    const added = !!visiblePage?.inLibrary || !!visiblePage && addedKey === pageKey(visiblePage);
    setButtonLabel(addButton, added ? t("popupAlreadyAdded") : addButton === pageAdd ? t("popupAddTrack") : t("overlayAdd"), added ? Check : Plus);
    addButton.disabled = added || !!pendingAdd;
  }
  paintLike(rowHeart, !!visiblePage?.liked, visiblePage?.pageTarget, !pageRow.hidden);
  rowHeart.disabled = !!pendingAdd;
  setOdometer(likes, current?.likedBy || 0, value => t("overlay1PeerLikes", value));
  likes.hidden = preview || !current?.likedBy;
  const liked = preview ? visiblePage?.liked : current?.liked;
  heart.hidden = !!globalPreview;
  heart.disabled = preview && !!pendingAdd;
  previous.disabled = next.disabled = preview || !!globalPreview || preparing || playbackRequested;
  if (Boolean(heart.textContent) !== preview) heart.replaceChildren(createIcon(Heart), ...(preview ? [t("friendsLiked")] : []));
  heart.classList.toggle("icon-label", preview);
  paintLike(heart, !!liked, preview ? visiblePage?.pageTarget : current?.track.id, !heart.hidden);
  const artwork = preview && visiblePage?.remote ? localPageArtwork(visiblePage.thumbnail)
    : preview && sourceArtwork && visiblePage?.pageTarget === sourceArtwork.target && sourceArtwork.status !== "failed"
      ? sourceArtwork.data
      : sanitizeArtwork(displayed && "artwork" in displayed ? displayed.artwork : undefined);
  image.hidden = !artwork || artwork === failedArtwork;
  if (!artwork) {
    image.removeAttribute("src");
    failedArtwork = undefined;
  } else if (image.getAttribute("src") !== artwork) {
    failedArtwork = undefined;
    image.src = artwork;
    image.hidden = false;
  }
  updateLighting(!preview && current && !image.hidden ? artwork : undefined);
  if (trackChanged && displayedTrack && !(isPlayerTab && wasPagePreview)) {
    for (const previous of root.querySelectorAll(".crossfade-old")) { animations.get(previous)?.cancel(); animations.delete(previous); previous.remove(); }
    if (oldImage) {
      oldImage.classList.add("crossfade-old");
      if (wasPagePreview) oldImage.classList.add("page-preview-old");
      art.append(oldImage);
      fadeOld(oldImage);
    }
    if (oldTitle) {
      const outgoing = element("span", "crossfade-old title", oldTitle);
      if (wasPagePreview) outgoing.classList.add("page-preview-old");
      outgoing.style.top = `${title.offsetTop}px`;
      outgoing.style.bottom = "auto";
      details.append(outgoing);
      fadeOld(outgoing);
    }
    animateElement(image, [{ opacity: 0 }, { opacity: 1 }], motion.fade);
    // The outgoing title overlays the incoming text while their opacity changes.
    const incoming = element("span", "", displayed?.title || "");
    title.replaceChildren(incoming);
    animateElement(incoming, [{ opacity: 0 }, { opacity: 1 }], motion.fade);
  }
  displayedTrack = trackKey;
  if (preview) {
    updatePagePlayback();
  } else {
    updatePlaybackIndicator(state.playing);
    toggle.disabled = globalPreview?.loading === true || preparing || playbackRequested;
    pillToggle.disabled = (!current && !globalPreview) || toggle.disabled;
    progress.hidden = !current && !globalPreview;
    progressTime.hidden = true;
    progress.removeAttribute("aria-disabled");
    progress.tabIndex = 0;
    updateExtensionProgress();
  }
  pillTrackTitle.textContent = preparing ? t("dashboardPreparingYouTube") : globalPreview ? `${globalPreview.title} · ${globalPreview.loading ? t("overlayFetchingAudio") : t("popupPreviewHint")}` : preview && visiblePage?.remote
    ? t("overlay12InAnotherTab", visiblePage.title, visiblePage.site) : displayed && "localAudioId" in displayed && displayed.localAudioId
    ? `${displayed.title} · ${playerTrackArtist(displayed)}` : displayed?.title || t("overlayAddTracksInTheDashboard");
  peerInfo.hidden = state.showDeveloperInfo !== true;
  if (state.network === "online") setOdometer(peers, state.nearbyPeers, value => t("overlayNearbyPeers1", value));
  else peers.textContent = state.network === "connecting" ? t("dashboardConnecting") : t("dashboardOffline");
  const spotify = parseSpotifyUrl(location.href);
  const urlTrackId = playlistPageTrackId(location.href);
  // The page song's own buttons (preview or row) already add this page; don't repeat them for the URL.
  const pageButtonsShown = !!visiblePage && !visiblePage.remote && usesPageAdd();
  urlPlaylistAdd.hidden = isPlayerTab || !urlTrackId || pageButtonsShown || !visiblePage?.remote && visiblePage?.trackId === urlTrackId;
  setButtonLabel(urlPlaylistAdd, visiblePage?.remote ? t("overlayAddThisPageSTrackToAPlaylist") : t("overlayAddThisTrackToAPlaylist"), Plus);
  add.hidden = isPlayerTab || (!isWatchPage() && !spotify) || pageButtonsShown;
  const added = pageButtonsShown && visiblePage ? !!visiblePage.inLibrary || addedKey === pageKey(visiblePage)
    : addedKey === urlAddKey() || libraryUrlKey === urlAddKey() && urlInLibrary;
  add.disabled = !!pendingAdd || usesPageAdd() && !!latestPage && pageKey(page) !== pageKey(latestPage);
  const addLabel = added ? t("popupAlreadyAdded") : spotify?.type === "album" ? t("overlayAddThisAlbum")
    : spotify?.type === "playlist" ? t("overlayAddThisPlaylist") : visiblePage?.remote ? t("overlayAddThisPageSTrack") : t("popupAddTrack");
  setButtonLabel(add, addLabel, added ? Check : Plus);
  add.disabled ||= added;
  const feedback = pendingAdd ?? retryAdd;
  const firstFeedbackHidden = addFeedback.hidden;
  addFeedback.hidden = !feedback || !sameAddTarget(feedback);
  retry.hidden = !retryAdd;
  result.textContent = addFeedback.hidden ? "" : pendingAdd ? t("overlayAdding") : t("playlistPickerAddTimedOut");
  if (feedback && !addFeedback.hidden) {
    const anchor = feedback.fromPage ? preview ? pageAdd : pageRow : add;
    if (anchor.nextElementSibling !== addFeedback) anchor.after(addFeedback);
  }
  if (firstFeedbackHidden !== addFeedback.hidden && gesture) deferredLayout ??= first;
  player.classList.toggle("minimized", ui?.minimized || false);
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

let gesture: { target: HTMLElement; pointerId: number; startX: number; startY: number; originX: number; originY: number; x: number; y: number; samples: { x: number; y: number; at: number }[] } | undefined;
let dragFrame = 0;
let suppressClick = false;

function dragVisualPosition(): { x: number; y: number } {
  if (!ui) return { x: 12, y: 12 };
  const bounds = player.getBoundingClientRect();
  const maxX = Math.max(12, innerWidth - (player.offsetWidth || bounds.width) - 12);
  const maxY = Math.max(12, innerHeight - (player.offsetHeight || bounds.height) - 12);
  return !motionPreference.matches
    ? { x: rubberBand(ui.x, 12, maxX, 24), y: rubberBand(ui.y, 12, maxY, 24) }
    : { x: Math.max(12, Math.min(maxX, ui.x)), y: Math.max(12, Math.min(maxY, ui.y)) };
}

function paintDrag(): void {
  dragFrame = 0;
  if (!gesture || !ui || !dragging) return;
  const visual = dragVisualPosition();
  if (motionPreference.matches) {
    host.style.setProperty("left", `${visual.x}px`, "important");
    host.style.setProperty("top", `${visual.y}px`, "important");
    host.style.transform = "";
  } else {
    host.style.setProperty("left", `${gesture.originX}px`, "important");
    host.style.setProperty("top", `${gesture.originY}px`, "important");
    host.style.transform = `translate3d(${visual.x - gesture.originX}px, ${visual.y - gesture.originY}px, 0)`;
  }
  host.style.willChange = motionPreference.matches ? "" : "transform";
  dragShield.style.left = `${-visual.x}px`;
  dragShield.style.top = `${-visual.y}px`;
}

function moveDrag(event: PointerEvent): void {
  if (!gesture || event.pointerId !== gesture.pointerId || !ui) return;
  gesture.x = event.clientX;
  gesture.y = event.clientY;
  gesture.samples.push({ x: event.clientX, y: event.clientY, at: event.timeStamp });
  while (gesture.samples.length > 2 && event.timeStamp - gesture.samples[1].at > 100) gesture.samples.shift();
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
  if (!dragFrame) dragFrame = requestAnimationFrame(paintDrag);
}

function finishDrag(event?: PointerEvent): void {
  if (!gesture || (event && event.pointerId !== gesture.pointerId)) return;
  if (event?.type === "pointerup") moveDrag(event);
  if (dragFrame) cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  if (dragging) paintDrag();
  const releasePosition = dragVisualPosition();
  const ended = gesture;
  const last = ended.samples.at(-1)!;
  const first = ended.samples[0];
  const seconds = Math.max(.008, (last.at - first.at) / 1000);
  const weight = event?.type === "pointerup" ? Math.max(0, 1 - (event.timeStamp - last.at) / 100) : 0;
  const velocity = [(last.x - first.x) * weight / seconds, (last.y - first.y) * weight / seconds];
  gesture = undefined;
  const moved = dragging;
  const pendingLayout = deferredLayout;
  deferredLayout = undefined;
  dragging = false;
  player.classList.remove("dragging");
  dragShield.hidden = true;
  host.style.willChange = "";
  host.style.transform = "";
  if (deferredResult) {
    paintResult(deferredResult);
    deferredResult = undefined;
  }
  if ((moved || pendingLayout) && ui) {
    host.style.setProperty("left", `${ui.x}px`, "important");
    host.style.setProperty("top", `${ui.y}px`, "important");
    positionHost(!moved, true, moved ? releasePosition : undefined, velocity);
    if (pendingLayout) flipPlayer(pendingLayout);
    if (moved) saveUi();
  }
  if (ended.target.hasPointerCapture?.(ended.pointerId)) ended.target.releasePointerCapture(ended.pointerId);
  if (moved) suppressClickTimer = setTimeout(() => { suppressClickTimer = undefined; suppressClick = false; }, 0);
}

for (const handle of [header, pill]) {
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || gesture || !ui || (event.target as Element).closest(".volume-control, input") || pillClose.contains(event.target as Node) || (handle === header && (event.target as Element).closest("button"))) return;
    if (animations.has(host) || hostSpring.value.some(value => value !== 0)) {
      const visual = host.getBoundingClientRect();
      animations.get(host)?.cancel();
      animations.delete(host);
      hostSpring.set([0, 0]);
      ui = { ...ui, x: visual.left, y: visual.top };
      host.style.setProperty("left", `${ui.x}px`, "important");
      host.style.setProperty("top", `${ui.y}px`, "important");
    }
    const captureTarget = handle === pill ? (event.target as Element).closest("button") ?? handle : handle;
    gesture = { target: captureTarget, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originX: ui.x, originY: ui.y, x: event.clientX, y: event.clientY, samples: [{ x: event.clientX, y: event.clientY, at: event.timeStamp }] };
    suppressClick = false;
    captureTarget.setPointerCapture(event.pointerId);
  }, { signal: lifecycle.signal });
  handle.addEventListener("pointermove", moveDrag, { signal: lifecycle.signal });
  handle.addEventListener("pointerup", finishDrag, { signal: lifecycle.signal });
  handle.addEventListener("pointercancel", finishDrag, { signal: lifecycle.signal });
  handle.addEventListener("lostpointercapture", finishDrag, { signal: lifecycle.signal });
  handle.addEventListener("click", event => {
    if (!suppressClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClick = false;
  }, { capture: true, signal: lifecycle.signal });
}
window.addEventListener("resize", () => {
  if (gesture) finishDrag();
  positionHost(true, true);
}, { signal: lifecycle.signal });
document.addEventListener("yt-navigate-finish", render, { signal: lifecycle.signal });
window.addEventListener("popstate", render, { signal: lifecycle.signal });
window.addEventListener("pageshow", event => {
  pagePaused = false;
  if (!event.persisted) {
    if (pageInitialized) acceptPage(latestPage);
    return;
  }
  cancelPageUpdate();
  latestPage = page;
  pageInitialized = false;
  dismissCloseToast();
  // A restored document must receive the current tab state before becoming visible.
  state = undefined;
  updateVisibility(false);
  player.hidden = true;
  host.style.setProperty("display", "none", "important");
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  connect();
}, { signal: lifecycle.signal });
// Content scripts have an isolated history object, so observe the shared URL for SPA navigation.
{
  let previousUrl = location.href;
  navigationTimer = setInterval(() => {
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

function pageKey(value: OverlayState["page"]): string {
  return value ? value.pageTarget || value.trackId || JSON.stringify([value.site, value.title, value.artist]) : "";
}

function pageForCurrentUrl(value: OverlayState["page"]): OverlayState["page"] {
  if (!value?.remote && (value?.site === "YouTube" || value?.site === "YouTube Music") && value.youtubePageKey !== pagePlaybackVideoKey(location.href)) return;
  return value;
}

function discardNavigatedPage(): void {
  // Do not debounce a previous watch page into the new URL. Keep the 500ms
  // stabilisation for changes within the same page (or other music sites).
  if (page && !pageForCurrentUrl(page)) page = undefined;
  if (latestPage && !pageForCurrentUrl(latestPage)) {
    latestPage = undefined;
    cancelPageUpdate();
  }
}

function cancelPageUpdate(): void {
  if (pageUpdateTimer) clearTimeout(pageUpdateTimer);
  pageUpdateTimer = undefined;
}

function acceptPage(value: OverlayState["page"]): void {
  discardNavigatedPage();
  if (value && !pageForCurrentUrl(value)) return;
  const previousKey = pageKey(latestPage);
  latestPage = value;
  // Initialize the first snapshot directly, and keep status changes for the displayed song current.
  // Remote selection/clearing is authoritative, and never debounced into the
  // next track. Preserve the existing stabilization for local metadata only.
  if (value?.remote || page?.remote || !pageInitialized || pageKey(value) === pageKey(page)) {
    cancelPageUpdate();
    pageInitialized = true;
    page = value;
    return;
  }
  if (pageUpdateTimer && previousKey === pageKey(value)) return;
  cancelPageUpdate();
  if (document.hidden || pagePaused) return;
  pageUpdateTimer = setTimeout(() => {
    pageUpdateTimer = undefined;
    page = latestPage;
    render();
  }, 500);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) cancelPageUpdate();
  else {
    if (pageInitialized) acceptPage(latestPage);
    render();
  }
}, { signal: lifecycle.signal });
window.addEventListener("pagehide", () => {
  pagePaused = true;
  cancelPageUpdate();
}, { signal: lifecycle.signal });
function receive(message: OverlayOutbound): void {
  if (message.type === "page-command-result") {
    if (!message.ok) showResult(formatAppError(message, "overlayCouldNotControlTheSourceTab"));
    return;
  }
  if (message.type === "overlay-ui-saved") {
    if (message.requestId === localUiPending?.requestId) localUiPending = undefined;
    return;
  }
  if (message.type === "overlay-visibility-result") {
    if (!pendingVisibility || message.request !== pendingVisibility.type || message.scope !== pendingVisibility.scope) return;
    if (!message.ok) {
      failVisibility(formatAppError(message, "overlayCouldNotChangeMiniPlayerVisibility"));
      return;
    }
    pendingVisibility = undefined;
    const hidden = message.request === "overlay-hide";
    if (message.changed || hidden) tabHidden = hidden;
    if (hidden && message.changed) showCloseToast();
    else dismissCloseToast();
    render();
    return;
  }
  if (message.type === "overlay-result") {
    if (message.requestId !== undefined) {
      if (message.requestId !== pendingAdd?.requestId) return;
      finishAdd(message.ok, message.ok && message.alreadyAdded);
      return;
    }
    showResult(message.ok ? message.alreadyAdded ? t("overlayAlreadyAdded") : t("overlayAdded") : formatAppError(message, "dashboardFailed"));
    return;
  }
  if (message.type !== "state" || !message.state) return;
  state = message.state;
  if (message.urlTrackId === (playlistPageTrackId(location.href) ?? null)) {
    libraryUrlKey = message.urlTrackId ?? "";
    urlInLibrary = message.addedToLibrary === true;
  }
  playbackModes.update(state);
  siteHidden = message.siteHidden || false;
  tabHidden = message.tabHidden || false;
  isPlayerTab = message.isPlayerTab || false;
  if (isPlayerTab) {
    cancelPageUpdate();
    page = latestPage = undefined;
    pageInitialized = true;
    for (const outgoing of root.querySelectorAll(".row-old, .page-label.crossfade-old, .page-preview-old")) {
      animations.get(outgoing)?.cancel();
      animations.delete(outgoing);
      outgoing.remove();
    }
  } else if (message.page?.remote || page?.remote || location.hostname !== "www.youtube.com" || message.urlTrackId === undefined
    || message.urlTrackId === (playlistPageTrackId(location.href) ?? null)) {
    acceptPage(message.page);
  }
  receivedAt = performance.now();
  acceptUi(message.overlayUi);
  preparePageArtwork();
  render();
  reportPageMedia();
}

function acceptUi(value: unknown): void {
  if (!gesture && !localUiPending && validUi(value)) ui = { ...value };
}

function scheduleReconnect(): void {
  if (stopped) return;
  if (!runtimeAvailable()) { stop(); return; }
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    connect();
  }, reconnectDelay);
  reconnectDelay = Math.min(10000, reconnectDelay * 2);
}

function connect(): void {
  if (stopped) return;
  try {
    if (!chrome.runtime.id) { stop(); return; }
    closePort();
    const connection = chrome.runtime.connect({ name: "overlay" });
    port = connection;
    const onMessage = (message: OverlayOutbound) => {
      if (port !== connection) return;
      reconnectDelay = 500;
      receive(message);
    };
    const onDisconnect = () => {
      if (port !== connection) return;
      if (!runtimeAvailable()) { stop(); return; }
      void chrome.runtime.lastError;
      port = undefined;
      if (page?.remote) {
        page = latestPage = undefined;
        cancelPageUpdate();
        render();
      }
      lastMediaReport = undefined;
      if (sourceArtwork) sourceArtwork.sent = false;
      detachPort?.();
      failVisibility();
      finishAdd(false);
      scheduleReconnect();
    };
    detachPort = () => {
      detachPort = undefined;
      try { connection.onMessage.removeListener(onMessage); } catch { /* Invalidated extension ports may reject cleanup. */ }
      try { connection.onDisconnect.removeListener(onDisconnect); } catch { /* Continue local cleanup. */ }
    };
    connection.onMessage.addListener(onMessage);
    connection.onDisconnect.addListener(onDisconnect);
    if (localUiPending) send(localUiPending);
  } catch { stop(); }
}

function runtimeAvailable(): boolean {
  try { return Boolean(chrome.runtime.id); } catch { return false; }
}

function closePort(): void {
  const previous = port;
  port = undefined;
  detachPort?.();
  try { previous?.disconnect(); } catch { /* The port may already be disconnected. */ }
}

function stop(): void {
  if (stopped) return;
  stopped = true;
  lifecycle.abort();
  sourceArtwork = undefined;
  try { chrome.runtime.onMessage.removeListener(onPageMediaCommand); } catch { /* Runtime invalidated. */ }
  cancelPageUpdate();
  clearTimeout(reconnectTimer);
  clearTimeout(hideTimer);
  clearTimeout(toastTimer);
  clearTimeout(addTimer);
  clearTimeout(suppressClickTimer);
  clearInterval(navigationTimer);
  clearInterval(progressTimer);
  reconnectTimer = hideTimer = toastTimer = suppressClickTimer = undefined;
  if (dragFrame) cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  if (gesture?.target.hasPointerCapture?.(gesture.pointerId)) gesture.target.releasePointerCapture(gesture.pointerId);
  gesture = undefined;
  cancelMotion();
  updateLighting(undefined);
  hostSpring.destroy();
  destroySeekMotion();
  volumeControl.destroy();
  pillVolume.destroy();
  completion.dismiss();
  try { theme.dispose(); } catch { /* Runtime invalidation can reject storage listener removal. */ }
  closePort();
  host.remove();
}

function updateProgress(position: number, duration = state?.duration || 0): void {
  const ratio = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  fill.style.transform = `scaleX(${ratio})`;
  seekThumbTrack.style.transform = `translateX(${ratio * 100}%)`;
  progress.setAttribute("aria-valuemax", String(duration));
  progress.setAttribute("aria-valuenow", String(Math.floor(position)));
}

function updatePlaybackIndicator(playing: boolean): void {
  const label = playing ? t("popupPause") : t("dashboardPlay");
  for (const control of [toggle, pillToggle]) {
    if (displayedPlaying !== playing) {
      const previous = control.firstElementChild as SVGSVGElement | null;
      const next = createIcon(playing ? Pause : Play);
      control.replaceChildren(next);
      if (displayedPlaying !== undefined && previous) animateIcon(next, previous);
    }
    control.title = label;
    control.setAttribute("aria-label", label);
    control.setAttribute("aria-pressed", String(playing));
  }
  displayedPlaying = playing;
}

function updatePagePlayback(): void {
  if (page?.remote) {
    const media = page.media;
    const playing = media?.available ? media.playing : page.playing;
    updatePlaybackIndicator(playing);
    pageLabel.textContent = pagePlaybackLabel(page, playing);
    toggle.disabled = pillToggle.disabled = !media?.available;
    const duration = media?.available ? media.duration : 0;
    progress.hidden = progressTime.hidden = !duration;
    const seekable = !!duration && !!media?.available && media.seekable;
    progress.setAttribute("aria-disabled", String(!seekable));
    progress.tabIndex = seekable ? 0 : -1;
    fill.classList.add("seeking");
    const position = remotePosition();
    updateProgress(position, duration);
    progressTime.textContent = `${formatPageTime(position)} / ${formatPageTime(duration)}`;
    return;
  }
  const media = previewMedia();
  const playing = media ? mediaPlaying(media) : !!page?.playing;
  updatePlaybackIndicator(playing);
  if (page) pageLabel.textContent = pagePlaybackLabel(page, playing);
  progressTime.hidden = true;
  toggle.disabled = pillToggle.disabled = !media;
  const duration = mediaDuration(media);
  progress.hidden = !duration;
  const seekable = !!duration && !!media?.seekable.length;
  progress.setAttribute("aria-disabled", String(!seekable));
  progress.tabIndex = seekable ? 0 : -1;
  // Page media updates much more frequently than the background state. Don't
  // lag behind the actual playback position with the one-second transition.
  fill.classList.add("seeking");
  updateProgress(duration && media ? Math.max(0, Math.min(duration, media.currentTime)) : 0, duration);
}

function formatPageTime(seconds: number): string {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function pagePlaybackLabel(value: NonNullable<OverlayState["page"]>, playing: boolean): string {
  const site = value.remote ? t("overlaySiteInAnotherTab", value.site) : value.site;
  return t(playing ? "overlayPlayingOnSite" : "overlayPausedOnSite", site);
}

// Source-side operations are independent of whether the overlay is visible,
// minimized, or currently showing the extension's own player.
function sourcePage(target?: string): OverlayState["page"] {
  const value = pageForCurrentUrl(latestPage);
  if (!state || stopped || pagePaused || isPlayerTab || !value?.pageTarget || value.remote
    || target !== undefined && value.pageTarget !== target) return;
  return value;
}

function sourceMetadataMatches(value: NonNullable<OverlayState["page"]>): boolean {
  const metadata = navigator.mediaSession?.metadata;
  return !!metadata && metadata.title.trim().slice(0, 200).trim() === value.title
    && metadata.artist.trim().slice(0, 120).trim() === value.artist
    && (metadata.album?.trim().slice(0, 200).trim() || undefined) === value.album;
}

// Only the source document requests the existing, allowlisted provider image.
// Re-encode it into a bounded JPEG before crossing the port so a different
// site's document never observes the provider URL in its resource requests.
interface SourceArtwork {
  target: string;
  url: string;
  status: "loading" | "ready" | "failed";
  data?: string;
  sent: boolean;
  loader?: HTMLImageElement;
}
let sourceArtwork: SourceArtwork | undefined;
function preparePageArtwork(): void {
  const source = sourcePage();
  const url = sanitizeArtwork(source?.artwork);
  if (!source?.pageTarget || !url) { sourceArtwork = undefined; return; }
  if (sourceArtwork?.target === source.pageTarget && sourceArtwork.url === url) {
    sendSourceArtwork();
    return;
  }
  sourceArtwork = undefined;
  if (state?.playing || state?.preparing || state?.preview || !sourceMetadataMatches(source)) return;
  const pending: SourceArtwork = { target: source.pageTarget, url, status: "loading", sent: false };
  sourceArtwork = pending;
  const loader = new Image();
  pending.loader = loader;
  loader.crossOrigin = "anonymous";
  loader.referrerPolicy = "no-referrer";
  const complete = (data?: string) => {
    if (stopped || sourceArtwork !== pending || sanitizeArtwork(sourcePage(pending.target)?.artwork) !== url) return;
    pending.data = data;
    pending.status = data ? "ready" : "failed";
    pending.loader = undefined;
    sendSourceArtwork();
    render();
  };
  loader.onload = () => {
    try {
      const scale = Math.min(1, 192 / Math.max(loader.naturalWidth, loader.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(loader.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(loader.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) { complete(); return; }
      context.drawImage(loader, 0, 0, canvas.width, canvas.height);
      complete(localPageArtwork(canvas.toDataURL("image/jpeg", 0.8)));
    } catch { complete(); }
  };
  loader.onerror = () => complete();
  loader.src = url;
}

function sendSourceArtwork(): void {
  const source = sourceArtwork;
  if (!source?.data || source.sent) return;
  const value = sourcePage(source.target);
  if (value && sourceMetadataMatches(value)) {
    source.sent = send({ type: "page-artwork", pageTarget: source.target, thumbnail: source.data });
  }
}

function mediaSnapshot(media: HTMLMediaElement | undefined): PageMediaState {
  if (!media) return { available: false };
  const duration = mediaDuration(media);
  return { available: true, playing: mediaPlaying(media), duration,
    position: duration ? Math.max(0, Math.min(duration, media.currentTime)) : 0,
    seekable: !!duration && !!media.seekable.length,
    rate: Number.isFinite(media.playbackRate) && media.playbackRate >= 0 ? media.playbackRate : 1 };
}

let lastMediaReport: { target: string; media: PageMediaState; at: number } | undefined;
function reportPageMedia(force = false): void {
  const source = sourcePage();
  if (!source?.pageTarget) { lastMediaReport = undefined; return; }
  const media = mediaSnapshot(sourceMetadataMatches(source) ? pageMedia() : undefined);
  const now = performance.now();
  const last = lastMediaReport?.target === source.pageTarget ? lastMediaReport : undefined;
  if (last) {
    const previous = last.media;
    const changed = previous.available !== media.available || previous.available && media.available
      && (previous.playing !== media.playing || previous.duration !== media.duration
        || previous.seekable !== media.seekable || previous.rate !== media.rate);
    const moved = previous.available && media.available && previous.position !== media.position;
    // Even if a playing stream buffers at the same position, refresh its
    // anchor periodically so the receiver's interpolation cannot run away.
    const playing = media.available && media.playing;
    if (!changed && !(moved && force) && !((moved || playing) && now - last.at >= 2000)) return;
  }
  if (send({ type: "page-media", pageTarget: source.pageTarget, media })) {
    lastMediaReport = { target: source.pageTarget, media, at: now };
  }
}

function onPageMediaCommand(message: PageMediaCommand, sender: chrome.runtime.MessageSender, reply: (result: PageMediaReply) => void): boolean | void {
  if (message?.type !== "page-media-command" || sender.id !== chrome.runtime.id) return;
  if (typeof message.pageTarget !== "string" || !message.pageTarget) { reply({ ok: false }); return; }
  const source = sourcePage(message.pageTarget);
  if (!source || !sourceMetadataMatches(source)) { reply({ ok: false }); return; }
  const media = pageMedia();
  if (message.cmd === "validate") { reply({ ok: true, media: mediaSnapshot(media) }); return; }
  if (!media) { reply({ ok: false }); return; }
  const perform = async () => {
    switch (message.cmd) {
      case "play": await media.play(); break;
      case "pause": media.pause(); break;
      case "seek":
        if (!Number.isFinite(message.value) || !mediaDuration(media) || !seekMedia(media, message.value!)) return false;
        break;
      default: return false;
    }
    return !!sourcePage(message.pageTarget) && sourceMetadataMatches(source) && pageMedia() === media;
  };
  void perform().then(ok => {
    if (ok) { reportPageMedia(true); reply({ ok: true, media: mediaSnapshot(media) }); }
    else reply({ ok: false });
  }, () => reply({ ok: false }));
  return true;
}

function refreshPagePlayback(): void {
  const wasHidden = progress.hidden;
  updatePagePlayback();
  if (wasHidden !== progress.hidden && !gesture) positionHost(false, true);
}

function updateExtensionProgress(): void {
  if (!state) return;
  fill.classList.toggle("seeking", performance.now() < seekUntil || !state.playing);
  updateProgress(currentPosition());
}

function animate(): void {
  reportPageMedia();
  if (playerVisible && state && !document.hidden) {
    if (preview) refreshPagePlayback();
    else updateExtensionProgress();
  }
}
// Native media events do not bubble; listen in the capture phase so replaced
// elements (including SPA navigations) don't require an individual listener.
for (const name of ["play", "playing", "pause", "ended", "timeupdate", "seeking", "seeked",
  "durationchange", "loadedmetadata", "emptied", "progress", "error", "ratechange"]) {
  document.addEventListener(name, event => {
    if (!(event.target instanceof HTMLMediaElement)) return;
    if (preview && playerVisible && state && !page?.remote) refreshPagePlayback();
    reportPageMedia(name === "seeked" || name === "pause" || name === "play" || name === "ended");
  }, { capture: true, signal: lifecycle.signal });
}
chrome.runtime.onMessage.addListener(onPageMediaCommand);
connect();
if (!stopped) progressTimer = setInterval(animate, 1000);
animate();
