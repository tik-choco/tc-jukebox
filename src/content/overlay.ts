import { sanitizeArtwork } from "../core/protocol";
import type { OverlayOutbound, OverlayState, PlayerView } from "../shared/messages";
import { parseSpotifyUrl } from "../shared/spotify-embed";
import type { OverlayUi } from "../shared/storage";

const host = document.createElement("tc-jukebox-player");
const root = host.attachShadow({ mode: "closed" });
const style = document.createElement("style");
style.textContent = `
  :host { all: initial; position: fixed; z-index: 2147483646; display: none; }
  * { box-sizing: border-box; }
  .player { width: min(318px, calc(100vw - 32px)); color: #f2f2f5; background: rgb(28 28 33 / 96%); border: 1px solid #3a3a44; border-radius: 16px; box-shadow: 0 8px 32px #0003; font: 14px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; overflow: hidden; }
  button { appearance: none; display: inline-flex; align-items: center; justify-content: center; border: 0; background: transparent; color: inherit; font: inherit; padding: 6px; cursor: pointer; border-radius: 8px; }
  button:hover { background: #ffffff10; }
  button:focus-visible, .progress:focus-visible { outline: 2px solid #b7a3ff; outline-offset: 2px; }
  button:disabled { opacity: .45; cursor: default; }
  svg { width: 20px; height: 20px; flex-shrink: 0; }
  .header { display: flex; align-items: center; gap: 8px; padding: 12px 12px 10px; font-size: 16px; font-weight: 700; cursor: grab; touch-action: none; user-select: none; }
  .header > svg { color: #b7a3ff; }
  .header span { flex: 1; }
  .header button { font-size: 18px; font-weight: 400; width: 28px; height: 28px; }
  .body { padding: 0 13px; }
  .track { display: flex; align-items: center; gap: 10px; margin: 2px 0 14px; }
  .art { flex: 0 0 64px; height: 64px; border-radius: 15px; background: linear-gradient(140deg, #b7a3ff, #67458a 48%, #222033); overflow: hidden; }
  .art img { width: 100%; height: 100%; object-fit: cover; }
  .details { min-width: 0; flex: 1; }
  .title { font-size: 17px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .artist { color: #b8b8c4; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .likes { color: #b8b8c4; font-size: 13px; }
  .heart { color: #b7a3ff; padding: 3px; }
  .page-label { color: #b7a3ff; font-size: 12px; margin-bottom: 3px; }
  .page-row { display: flex; align-items: center; gap: 5px; margin-bottom: 10px; font-size: 12px; }
  .page-row span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .page-row button { flex-shrink: 0; padding: 4px; color: #b7a3ff; }
  .progress { height: 12px; width: 100%; cursor: pointer; display: flex; align-items: center; touch-action: none; }
  .rail { width: 100%; height: 3px; border-radius: 4px; background: #3a3a44; overflow: hidden; }
  .fill { height: 100%; width: 100%; transform: scaleX(0); transform-origin: left; background: #b7a3ff; border-radius: inherit; }
  .controls { display: flex; gap: 20px; justify-content: center; align-items: center; padding: 9px 0 21px; }
  .controls button { width: 34px; height: 34px; }
  .controls .toggle { width: 44px; height: 44px; background: #b7a3ff; color: #201735; border-radius: 50%; }
  .controls .toggle:hover { background: #c6b6ff; }
  .footer { margin: 0 13px; padding: 13px 0 15px; border-top: 1px solid #3a3a44; display: flex; align-items: center; gap: 8px; font-weight: 600; }
  .footer > svg { color: #a7dcc6; }
  .footer span { flex: 1; }
  .footer button { padding: 3px; }
  .notice { color: #b8b8c4; font-size: 12px; margin: 0 0 12px; }
  .empty, .add { display: flex; width: 100%; color: #b7a3ff; border: 1px solid #3a3a44; margin: 8px 0 14px; padding: 9px; }
  .pill { display: none; align-items: center; gap: 7px; padding: 7px 10px; cursor: pointer; }
  .pill button { width: 32px; height: 32px; border-radius: 50%; background: #b7a3ff; color: #201735; flex-shrink: 0; }
  .pill-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .player.minimized { border-radius: 28px; }
  .minimized .header, .minimized .body, .minimized .footer { display: none; }
  .minimized .pill { display: flex; }
  [hidden] { display: none !important; }
`;
root.append(style);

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
let page: OverlayState["page"];
let preview = false;
let failedArtwork: string | undefined;
let receivedAt = performance.now();
let isPlayerTab = false;
let ui: OverlayUi | undefined;
let reconnectDelay = 500;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let dragging = false;

function send(message: object): void {
  try { port?.postMessage(message); } catch { scheduleReconnect(); }
}

function command(cmd: "toggle" | "next" | "prev" | "like" | "seek", value?: number): void {
  send({ type: "cmd", cmd, value });
}

const player = element("section", "player");
player.setAttribute("aria-label", "TC Jukebox ミニプレーヤー");
const header = element("div", "header");
header.append(icon("wave"), element("span", "", "TC Jukebox"), button("−", () => setMinimized(true)));
header.lastElementChild?.setAttribute("aria-label", "最小化");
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
const likes = element("div", "likes");
details.append(pageLabel, title, artist, likes);
const heart = button("いいね", () => {
  if (preview) addPage(!page?.liked);
  else command("like");
}, "heart", "heart");
track.append(art, details, heart);
const pageRow = element("div", "page-row");
const pageSummary = element("span");
const rowAdd = button("＋ 追加", () => addPage());
const rowHeart = button("♡ いいね", () => addPage(!page?.liked));
pageRow.append(pageSummary, rowAdd, rowHeart);
const pageAdd = button("＋ 追加", () => addPage(), undefined, "add page-add");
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
const toggle = button("再生", () => command("toggle"), "play", "toggle");
controls.append(button("前へ", () => command("prev"), "prev"), toggle, button("次へ", () => command("next"), "next"));
const notice = element("p", "notice", "再生タブをクリックして開始してください");
const empty = button("ダッシュボードで曲を追加", () => send({ type: "open-dashboard" }), undefined, "empty");
const result = element("p", "notice");
result.hidden = true;
result.setAttribute("role", "status");
const add = button("＋ この曲を追加", () => {
  result.textContent = "追加しています…";
  result.hidden = false;
  send({ type: parseSpotifyUrl(location.href) ? "add-page-url" : "add-current" });
}, undefined, "add");
body.append(pageRow, track, pageAdd, progress, controls, notice, empty, add, result);
const footer = element("div", "footer");
const peers = element("span");
footer.append(icon("people"), peers, button("ダッシュボードを開く", () => send({ type: "open-dashboard" }), "queue"));
const pill = element("div", "pill");
pill.tabIndex = 0;
pill.setAttribute("role", "button");
pill.setAttribute("aria-label", "ミニプレーヤーを展開");
const pillToggle = button("再生", () => command("toggle"), "play");
pillToggle.addEventListener("click", event => event.stopPropagation());
const pillTitle = element("span", "pill-title");
pill.append(pillToggle, pillTitle);
pill.addEventListener("click", () => setMinimized(false));
pill.addEventListener("keydown", event => {
  if (event.target === pill && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    setMinimized(false);
  }
});
player.append(header, body, footer, pill);
root.append(player);
document.documentElement.append(host);

function currentPosition(): number {
  if (!state) return 0;
  const elapsed = state.playing ? (performance.now() - receivedAt) / 1000 : 0;
  return Math.max(0, Math.min(state.duration || state.position, state.position + elapsed));
}

function saveUi(): void {
  if (ui) send({ type: "overlay-ui", overlayUi: ui });
}

function positionHost(save = false): void {
  if (!ui) return;
  const bounds = player.getBoundingClientRect();
  const x = Math.max(0, Math.min(Math.max(0, innerWidth - bounds.width), ui.x));
  const y = Math.max(0, Math.min(Math.max(0, innerHeight - bounds.height), ui.y));
  const changed = x !== ui.x || y !== ui.y;
  ui = { ...ui, x, y };
  host.style.left = `${x}px`;
  host.style.top = `${y}px`;
  if (save && changed) saveUi();
}

function setMinimized(minimized: boolean): void {
  if (!ui) return;
  ui = { ...ui, minimized };
  player.classList.toggle("minimized", minimized);
  positionHost();
  saveUi();
}

function isWatchPage(): boolean {
  const url = new URL(location.href);
  return url.hostname === "www.youtube.com" && url.pathname === "/watch" && /^[\w-]{11}$/.test(url.searchParams.get("v") || "");
}

function addPage(liked?: boolean): void {
  result.textContent = "更新しています…";
  result.hidden = false;
  send(liked === undefined ? { type: "add-page" } : { type: "add-page", liked });
}

function render(): void {
  if (!state) return;
  host.style.display = state.overlayEnabled ? "block" : "none";
  if (!state.overlayEnabled) return;
  const current = state.current;
  const visiblePage = isPlayerTab ? undefined : page;
  preview = !!visiblePage && !state.playing;
  track.hidden = !current && !preview;
  progress.hidden = !current || preview;
  controls.hidden = !current;
  empty.hidden = !!current || preview;
  notice.hidden = !state.needsGesture || preview;
  const displayed = preview ? visiblePage : current?.track;
  title.textContent = displayed?.title || "";
  title.title = displayed?.title || "";
  artist.textContent = displayed?.artist || "";
  const siteLabel = visiblePage ? `${visiblePage.site} で${visiblePage.playing ? "再生中" : "一時停止中"}` : "";
  pageLabel.textContent = siteLabel;
  pageLabel.hidden = !preview;
  pageRow.hidden = !visiblePage || preview;
  pageSummary.textContent = visiblePage ? `${siteLabel}: ${visiblePage.title} — ${visiblePage.artist}` : "";
  pageSummary.title = pageSummary.textContent;
  pageAdd.hidden = !preview;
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
  const label = state.playing ? "一時停止" : "再生";
  for (const control of [toggle, pillToggle]) {
    control.replaceChildren(icon(state.playing ? "pause" : "play"));
    control.title = label;
    control.setAttribute("aria-label", label);
  }
  pillToggle.disabled = !current;
  pillTitle.textContent = displayed?.title || "ダッシュボードで曲を追加";
  peers.textContent = state.network === "online" ? `近くのピア：${state.nearbyPeers}人` : state.network === "connecting" ? "接続中…" : "オフライン";
  const spotify = parseSpotifyUrl(location.href);
  add.hidden = isPlayerTab || (!isWatchPage() && !spotify);
  const addLabel = spotify?.type === "album" ? "＋ このアルバムを追加"
    : spotify?.type === "playlist" ? "＋ このプレイリストを追加" : "＋ この曲を追加";
  add.textContent = addLabel;
  add.title = addLabel;
  add.setAttribute("aria-label", addLabel);
  player.classList.toggle("minimized", ui?.minimized || false);
  if (!ui) {
    const bounds = player.getBoundingClientRect();
    ui = { x: innerWidth - bounds.width - 16, y: innerHeight - bounds.height - 16, minimized: false };
  }
  positionHost();
}

let startX = 0;
let startY = 0;
let originX = 0;
let originY = 0;
header.addEventListener("pointerdown", event => {
  if (event.button !== 0 || (event.target as Element).closest("button") || !ui) return;
  dragging = true;
  startX = event.clientX;
  startY = event.clientY;
  originX = ui.x;
  originY = ui.y;
  header.setPointerCapture(event.pointerId);
  header.style.cursor = "grabbing";
  event.preventDefault();
});
header.addEventListener("pointermove", event => {
  if (!dragging || !ui) return;
  ui = { ...ui, x: originX + event.clientX - startX, y: originY + event.clientY - startY };
  positionHost();
});
function finishDrag(): void {
  if (!dragging) return;
  dragging = false;
  header.style.cursor = "grab";
  saveUi();
}
header.addEventListener("pointerup", finishDrag);
header.addEventListener("pointercancel", finishDrag);
header.addEventListener("lostpointercapture", finishDrag);
window.addEventListener("resize", () => positionHost(true));
document.addEventListener("yt-navigate-finish", render);
window.addEventListener("popstate", render);
// Content scripts have an isolated history object, so observe the shared URL for SPA navigation.
if (location.hostname === "open.spotify.com") {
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
  if (message.type === "overlay-result") {
    result.textContent = message.ok ? "ライブラリを更新しました" : message.error;
    result.hidden = false;
    positionHost();
    return;
  }
  if (message.type !== "state" || !message.state) return;
  state = message.state;
  page = message.page;
  receivedAt = performance.now();
  isPlayerTab = message.isPlayerTab || false;
  if (!dragging) ui = validUi(message.overlayUi) ? message.overlayUi : undefined;
  render();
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
    connection.onMessage.addListener((message: OverlayOutbound) => {
      reconnectDelay = 500;
      receive(message);
    });
    connection.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === connection) port = undefined;
      scheduleReconnect();
    });
  } catch { scheduleReconnect(); }
}

chrome.storage.local.get("overlayUi").then(result => {
  if (!dragging && validUi(result.overlayUi)) ui = result.overlayUi;
  render();
}).catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.overlayUi && !dragging) {
    ui = validUi(changes.overlayUi.newValue) ? changes.overlayUi.newValue : undefined;
    render();
  }
});
function animate(): void {
  if (state?.overlayEnabled && !document.hidden) {
    const position = currentPosition();
    fill.style.transform = `scaleX(${state.duration > 0 ? position / state.duration : 0})`;
    progress.setAttribute("aria-valuemax", String(state.duration));
    progress.setAttribute("aria-valuenow", String(Math.floor(position)));
  }
  requestAnimationFrame(animate);
}
connect();
requestAnimationFrame(animate);
