// Manual, live YouTube check. Build first with node scripts/build.mjs --dev.
// node scripts/repro-youtube-spa.mjs [--player-tab | --cross-tab] [--chrome <exe>] [--url <watch URL>] [--next <video ID>]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { connect, evaluate, until } from "./ui-cdp.mjs";

const { values } = parseArgs({ options: {
  chrome: { type: "string" }, url: { type: "string" }, next: { type: "string" }, "player-tab": { type: "boolean" }, "cross-tab": { type: "boolean" },
} });
const playerTab = values["player-tab"] === true;
const crossTab = values["cross-tab"] === true;
assert.ok(!(playerTab && crossTab), "Cross-tab preview requires an ordinary, unowned source tab.");
const start = new URL(values.url ?? "https://www.youtube.com/watch?v=zKSsP2084nU&list=OLAK5uy_kNhM2yaBTOVwrcZJepB1C9P3-n5_Sfy5c");
const nextId = values.next ?? (values.url || playerTab ? null : "_vOcbrUsmjM");
// YouTube's watch_videos link opens a temporary playlist, including for a music -> non-music check.
const firstId = start.pathname === "/watch" ? start.searchParams.get("v")
  : start.pathname === "/watch_videos" ? start.searchParams.get("video_ids")?.split(",")[0] : null;
assert.ok(start.origin === "https://www.youtube.com" && /^[\w-]{11}$/.test(firstId ?? ""), "Expected a YouTube watch or watch_videos URL");
if (values.next) assert.match(values.next, /^[\w-]{11}$/);
const paths = values.chrome ? [values.chrome] : [
  process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA,
].filter(Boolean).map(root => join(root, "Google/Chrome/Application/chrome.exe"));
const chrome = (await Promise.all(paths.map(path => realpath(path).catch(() => null)))).find(Boolean);
assert.ok(chrome, "Chrome not found. Pass --chrome <path to Chrome>.");
const extension = await realpath("dist-dev");
const id = (await readFile(join(extension, "dev-extension-id.txt"), "utf8")).trim();
const origin = `chrome-extension://${id}`;
const temp = await realpath(tmpdir());
const profile = await mkdtemp(join(temp, "tc-jukebox-spa-"));
const output = `${profile}.json`;
const report = { start: start.href, playerTab, crossTab, chrome, samples: [], events: [] };
const browser = spawn(chrome, ["--headless", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--load-extension=${extension}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking",
  "--autoplay-policy=no-user-gesture-required", "--window-size=1440,1000", "--mute-audio", "about:blank"],
{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
const exited = once(browser, "exit");
void exited.catch(() => {});
const call = connect(browser);
const run = (session, expression) => evaluate(call, session, expression);
const targets = async () => (await call("Target.getTargets")).targetInfos;
const attach = async targetId => (await call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
const workerTarget = async () => (await targets()).find(t => t.type === "service_worker" && t.url === origin + "/background.js");
const frameContexts = new Map();
let page, worker, frame;

// This function runs independently in each existing execution world of the same frame.
// Keep the previous reference alive to compare wrappers within that world only.
function snapshot() {
  const probe = globalThis.__tcSpaProbe ??= { serial: 0 };
  const session = navigator.mediaSession;
  const metadata = session?.metadata;
  if (probe.previous !== metadata) {
    probe.serial++;
    probe.previous = metadata;
  }
  const reading = {
    at: Date.now(), href: location.href, timeOrigin: performance.timeOrigin,
    object: metadata ? probe.serial : null, playbackState: session?.playbackState,
    metadata: metadata ? { title: metadata.title, artist: metadata.artist, album: metadata.album,
      artwork: metadata.artwork.map(a => a.src) } : null,
  };
  if (globalThis.chrome?.runtime?.id) {
    const host = document.querySelector("[data-tc-jukebox-player]");
    const root = host && chrome.dom.openOrClosedShadowRoot(host);
    const visible = el => !!el?.checkVisibility({ visibilityProperty: true });
    const text = selector => {
      const el = root?.querySelector(selector);
      return visible(el) ? el.textContent.trim() : null;
    };
    reading.overlay = root ? { visible: visible(root.querySelector(".player")),
      title: text(".details .title"), artist: text(".details .artist"),
      label: text(".details .page-label"), row: text(".page-row:not(.row-old) > span"),
      add: text(".page-add") || text(".add") } : null;
  } else {
    const player = document.querySelector("#movie_player");
    const data = player?.getVideoData?.();
    const video = player?.querySelector("video");
    reading.player = { id: data?.video_id, title: data?.title, author: data?.author,
      ad: !!player?.classList.contains("ad-showing"), paused: video?.paused, position: video?.currentTime, duration: video?.duration,
      error: document.querySelector("yt-playability-error-supported-renderers, .ytp-error-content-wrap")?.innerText?.trim() };
    reading.documentTitle = document.title;
  }
  return reading;
}

function installEvents() {
  for (const name of ["yt-navigate-start", "yt-navigate-finish", "yt-page-data-updated", "popstate"]) {
    window.addEventListener(name, () => __tcSpaEvent(JSON.stringify({ at: Date.now(), name, href: location.href })), true);
  }
}

async function seedConsent(videoId) {
  const { settings } = await chrome.storage.local.get("settings");
  await chrome.storage.local.set({
    consent: { version: 1, decidedAt: Date.now(), global: "off", autoImport: true, allSites: false },
    settings: { ...settings, autoImport: true, overlayEnabled: true, ...(videoId ? { playbackTarget: "tab" } : {}) },
    ...(videoId ? { library: [{ track: { id: `yt:${videoId}`, youtubeId: videoId, title: "Player-tab fixture", artist: "Fixture", tags: [] },
      liked: true, disliked: false, shared: false, addedAt: Date.now(), plays: 0, skips: 0 }] } : {}),
  });
}

function observeWorker() {
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (msg?.type === "np-state") __tcSpaEvent(JSON.stringify({ at: Date.now(), name: msg.type,
      msg, senderUrl: sender.url, tabUrl: sender.tab?.url, tabId: sender.tab?.id, documentId: sender.documentId }));
  });
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.url || info.status) __tcSpaEvent(JSON.stringify({ at: Date.now(), name: "tabs.onUpdated",
      tabId, url: info.url, tabUrl: tab.url, status: info.status }));
  });
}

// Use an existing YouTube endpoint so the site's own click handler performs navigation.
function clickRelated(next) {
  const links = [...document.querySelectorAll("ytd-playlist-panel-renderer a[href], #related a[href], ytd-watch-next-secondary-results-renderer a[href]")];
  const current = new URL(location.href).searchParams.get("v");
  for (const a of links) {
    const url = new URL(a.href);
    const id = url.searchParams.get("v");
    if (url.origin !== location.origin || url.pathname !== "/watch" || !id || id === current || (next && next !== id)) continue;
    const target = { at: Date.now(), id, href: a.href, text: a.innerText.trim() || a.title };
    a.click();
    return target;
  }
}

function assistPlayback() {
  if (location.hostname === "consent.youtube.com" || document.querySelector("ytd-consent-bump-v2-lightbox")) {
    const buttons = [...document.querySelectorAll("button")];
    buttons.find(b => /^(reject all|すべて拒否)$/i.test(b.innerText.trim()))?.click();
    return;
  }
  const player = document.querySelector("#movie_player");
  if (player?.classList.contains("ad-showing")) {
    for (const el of document.querySelectorAll("button, [role=button]")) {
      if (!el.matches(".ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button") &&
        !/^(?:skip(?: ad(?:s|vertisement)?)?|(?:広告を?)?スキップ)$/i.test((el.innerText || el.ariaLabel || "").trim())) continue;
      if (!el.checkVisibility({ visibilityProperty: true }) || el.disabled) continue;
      const rect = el.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      if (el.contains(document.elementFromPoint(x, y))) return { x, y };
    }
  }
  const video = player?.querySelector("video");
  if (video?.paused && video.readyState >= 2) void video.play().catch(() => {});
}

// Destruction of a context is expected during the initial consent redirect.
async function readWorld(isolated) {
  const context = [...frameContexts.values()].find(c => c.auxData?.frameId === frame &&
    (isolated ? c.origin === origin && !c.auxData.isDefault : c.auxData.isDefault));
  if (!context) return null;
  const { result, exceptionDetails } = await call("Runtime.evaluate", {
    expression: `(${snapshot})()`, contextId: context.id, returnByValue: true,
  }, page).catch(error => {
    if (/context/i.test(error.message)) return {};
    throw error;
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result?.value ?? null;
}

async function sample() {
  const [main, isolated, background] = await Promise.all([readWorld(false), readWorld(true),
    run(worker, "chrome.storage.session.get(['pagePlaybackByTab','playerTabId','playerTabAdopted','playback','playerTabStart','playerWantsPlay'])")]);
  const entry = { at: Date.now(), main, isolated, background };
  report.samples.push(entry);
  return entry;
}

const nextSample = started => delay(Math.max(0, started + 175 - Date.now()));
let lastAssist = 0;
async function assist() {
  if (Date.now() - lastAssist < 1_000) return;
  lastAssist = Date.now();
  const point = await run(page, `(${assistPlayback})()`);
  if (!point) return;
  for (const type of ["mousePressed", "mouseReleased"]) {
    await call("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, page);
  }
  report.events.push({ at: Date.now(), name: "skip-ad" });
}
const isMusic = m => !!m?.title && !!m.artist && (!!m.album || /\s-\sTopic$/i.test(m.artist));
function showing(sample, title) {
  const overlay = sample.isolated?.overlay;
  return !!overlay?.visible && ((overlay.title === title && overlay.label === "YouTube で再生中")
    || overlay.row?.startsWith(`YouTube で再生中: ${title} — `));
}

async function checkCrossTab(baseline) {
  // Use another supported host so the test needs no optional all-sites grant.
  const { targetId } = await call("Target.createTarget", { url: "https://music.apple.com/jp/" });
  const session = await attach(targetId);
  const contexts = new Map();
  call.on("Runtime.executionContextCreated", ({ context }, s) => { if (s === session) contexts.set(context.id, context); });
  call.on("Runtime.executionContextDestroyed", ({ executionContextId }, s) => { if (s === session) contexts.delete(executionContextId); });
  call.on("Runtime.executionContextsCleared", (_, s) => { if (s === session) contexts.clear(); });
  await Promise.all([call("Page.enable", {}, session), call("Runtime.enable", {}, session)]);
  const receiverFrame = (await call("Page.getFrameTree", {}, session)).frameTree.frame.id;
  await call("Target.activateTarget", { targetId });
  async function receiver(expression) {
    const context = [...contexts.values()].find(c => c.auxData?.frameId === receiverFrame
      && c.origin === origin && !c.auxData.isDefault);
    if (!context) return null;
    const { result, exceptionDetails } = await call("Runtime.evaluate", {
      expression, contextId: context.id, returnByValue: true,
    }, session).catch(error => {
      if (/context/i.test(error.message)) return {};
      throw error;
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result?.value ?? null;
  }
  function inspectReceiver() {
    const host = document.querySelector("[data-tc-jukebox-player]");
    const root = host && chrome.dom.openOrClosedShadowRoot(host);
    const toggle = root?.querySelector(".toggle");
    if (!toggle || toggle.disabled || !toggle.checkVisibility({ visibilityProperty: true })) return null;
    const image = root.querySelector(".art img");
    const rect = toggle.getBoundingClientRect();
    return { title: root.querySelector(".details .title").textContent, label: root.querySelector(".page-label").textContent,
      pressed: toggle.getAttribute("aria-pressed"), duration: root.querySelector(".progress").getAttribute("aria-valuemax"),
      position: root.querySelector(".progress").getAttribute("aria-valuenow"),
      localThumbnail: !image.hidden && image.complete && image.naturalWidth > 0 && image.src.startsWith("data:image/jpeg;base64,"),
      x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }
  const readReceiver = () => receiver(`(${inspectReceiver})()`);
  const before = await until(async () => {
    const view = await readReceiver();
    return view?.title === baseline.main.metadata.title && view.label === "別のタブの YouTube で再生中"
      && view.pressed === "true" && Number(view.duration) > 0 && view.localThumbnail && view;
  }, "the other tab's remote preview");
  report.crossTabBefore = before;
  for (const type of ["mousePressed", "mouseReleased"]) {
    await call("Input.dispatchMouseEvent", { type, x: before.x, y: before.y, button: "left", clickCount: 1 }, session);
  }
  report.crossTabPaused = await until(async () => {
    const [source, view] = await Promise.all([readWorld(false), readReceiver()]);
    return source?.player.id === firstId && source.player.paused && view?.pressed === "false"
      && view.label === "別のタブの YouTube で一時停止中" && { source: source.player, receiver: view };
  }, "pause in the source tab and remote indicator");
  console.log("Paused YouTube via the mini-player on a different site");
}

try {
  report.chromeVersion = (await call("Browser.getVersion")).product;
  // Branded Chrome can ignore --load-extension. Load this same directory via the pipe then.
  if (!await workerTarget() && !(await targets()).some(t => t.url.startsWith(origin))) {
    assert.equal((await call("Extensions.loadUnpacked", { path: extension })).id, id);
  }
  const sw = await until(workerTarget, "extension service worker");
  worker = await attach(sw.targetId);
  const control = (await targets()).find(t => t.type === "page" && t.url.startsWith(origin + "/dashboard.html"))
    ?? await call("Target.createTarget", { url: origin + "/dashboard.html" });
  const dashboard = await attach(control.targetId);
  await until(() => run(dashboard, "!!globalThis.chrome?.runtime?.id"), "extension dashboard");
  const popupState = () => run(dashboard, "chrome.runtime.sendMessage({target:'background',type:'popup-state'})");
  assert.equal((await popupState())?.ok, true);
  await run(worker, `(${seedConsent})(${JSON.stringify(playerTab ? firstId : null)})`);
  // The worker caches local settings at startup. Restart it before opening YouTube.
  await call("Target.detachFromTarget", { sessionId: worker });
  await call("ServiceWorker.enable", {}, dashboard);
  await call("ServiceWorker.stopAllWorkers", {}, dashboard);
  await until(async () => !(await targets()).some(t => t.targetId === sw.targetId), "seeded worker to stop");
  await call("ServiceWorker.disable", {}, dashboard);
  const restored = await popupState();
  assert.equal(restored?.state?.consentPending, false, "Worker did not restore consent");
  worker = await attach((await until(workerTarget, "restarted service worker")).targetId);
  report.consent = await run(worker, "chrome.storage.local.get('consent').then(x => x.consent)");
  assert.equal(report.consent.autoImport, true);

  let targetId, ownedTabId;
  if (playerTab) {
    const result = await run(dashboard, "chrome.runtime.sendMessage({target:'background',type:'play',source:'library'})");
    assert.equal(result?.ok, true, JSON.stringify(result));
    ownedTabId = await until(() => run(worker, "chrome.storage.session.get('playerTabId').then(x => x.playerTabId)"), "owned player tab");
    report.ownedTabId = ownedTabId;
    const target = await until(async () => (await targets()).find(t => t.type === "page" &&
      URL.canParse(t.url) && new URL(t.url).searchParams.get("v") === firstId), "player tab target");
    targetId = target.targetId;
    assert.equal((await run(worker, `chrome.tabs.get(${ownedTabId})`)).pinned, true);
  } else ({ targetId } = await call("Target.createTarget", { url: "about:blank" }));
  page = await attach(targetId);
  call.on("Runtime.bindingCalled", (e, s) => {
    if ((s === page || s === worker) && e.name === "__tcSpaEvent") report.events.push(JSON.parse(e.payload));
  });
  call.on("Runtime.executionContextCreated", ({ context }, s) => { if (s === page) frameContexts.set(context.id, context); });
  call.on("Runtime.executionContextDestroyed", ({ executionContextId }, s) => { if (s === page) frameContexts.delete(executionContextId); });
  call.on("Runtime.executionContextsCleared", (_, s) => { if (s === page) frameContexts.clear(); });
  await Promise.all([call("Page.enable", {}, page), call("Runtime.enable", {}, page), call("Runtime.enable", {}, worker)]);
  frame = (await call("Page.getFrameTree", {}, page)).frameTree.frame.id;
  for (const s of [worker, page]) await call("Runtime.addBinding", { name: "__tcSpaEvent" }, s);
  await run(worker, `(${observeWorker})()`);
  await call("Page.addScriptToEvaluateOnNewDocument", { source: `if (window === top) (${installEvents})()` }, page);
  call.on("Page.navigatedWithinDocument", (e, s) => {
    if (s === page && e.frameId === frame) report.events.push({ at: Date.now(), name: "same-document", href: e.url });
  });
  await call("Target.activateTarget", { targetId });
  if (playerTab) await run(page, `(${installEvents})()`).catch(() => {});
  else {
    const nav = await call("Page.navigate", { url: start.href }, page);
    assert.ok(!nav.errorText, nav.errorText);
  }

  let baseline, readySince;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const started = Date.now();
    const current = await sample();
    const { main, isolated } = current;
    const playing = main?.player.id === firstId && !main.player.ad &&
      main.player.paused === false && main.player.position > 0 &&
      !!main.metadata?.title && !!main.metadata.artist && (values.url || isMusic(main.metadata));
    const correctOverlay = playerTab ? isolated?.overlay?.visible && isolated.overlay.title === "Player-tab fixture"
      && current.background.playerTabId === ownedTabId && current.background.playback?.playing === true
      : showing(current, main?.metadata?.title);
    if (playing && correctOverlay && isolated?.metadata?.title === main.metadata.title) {
      readySince ??= current.at;
      if (current.at - readySince >= (crossTab ? 2_000 : 15_000)) { baseline = current; break; }
    } else readySince = undefined;
    await assist();
    await nextSample(started);
  }
  assert.ok(baseline, "No stable baseline of visible video playback. Inspect the last sample for player errors, consent and metadata.");
  if (crossTab) {
    await checkCrossTab(baseline);
  } else {
  report.click = await until(() => run(page, `(${clickRelated})(${JSON.stringify(nextId)})`), "a different linked video");
  const destinationId = report.click.id;
  console.log(`Clicked ${baseline.main.player.title} -> ${report.click.text.replaceAll("\n", " ")}`);
  const end = report.click.at + 300_000;
  let destinationSince, final;
  do {
    const started = Date.now();
    final = await sample();
    const player = final.main?.player;
    if (player?.id === destinationId && !player.ad && player.paused === false && player.position > 0 &&
      player.title && player.title === final.main.metadata?.title) destinationSince ??= final.at;
    else destinationSince = undefined;
    if (destinationSince && final.at >= report.click.at + 15_000 && final.at >= destinationSince + 3_000) break;
    await assist();
    await nextSample(started);
  } while (Date.now() < end);
  assert.equal(final.main?.timeOrigin, baseline.main.timeOrigin, "Click replaced the document");
  assert.ok(report.events.some(e => e.name === "same-document" && e.at >= report.click.at && new URL(e.href).searchParams.get("v") === destinationId), "Missing same-document navigation");
  assert.equal(final.main.player.id, destinationId, "Player did not switch to the linked video");
  assert.ok(!final.main.player.ad && final.main.player.paused === false && final.main.player.position > 0, "Destination not playing");
  assert.equal(final.main.metadata?.title, final.main.player.title, "Media Session does not identify the destination video");
  assert.ok(destinationSince && final.at - destinationSince >= 3_000, "Destination playback did not settle");
  assert.ok(final.main.metadata?.title && final.main.metadata.title !== baseline.main.metadata.title, "No independently identifiable destination metadata");
  assert.ok(final.isolated?.overlay?.visible, "Mini player not visible");
  if (!values.url && !values.next && !playerTab) assert.ok(isMusic(final.main.metadata), "Expected the destination album track to qualify as music");
  assert.ok(showing(final, final.main.metadata.title), "Mini player did not display the destination video");
  if (playerTab) {
    assert.equal(final.background.playerTabId, null, "The browsed tab is still owned");
    assert.equal(final.background.playback?.playing, false);
    assert.equal(final.background.playerTabStart, null);
    assert.equal(final.background.playerWantsPlay, false);
    assert.match(final.isolated.overlay.add ?? "", /この曲を追加|追加済み/);
    const tab = await run(worker, `chrome.tabs.get(${ownedTabId})`);
    assert.equal(tab.pinned, true, "The user's tab was unexpectedly unpinned");
    assert.equal(new URL(tab.url).searchParams.get("v"), destinationId);
    const queue = await run(worker, "chrome.storage.local.get('player').then(x => x.player)");
    assert.equal(queue.queue[queue.queueIndex].youtubeId, firstId, "Original queue entry was lost");
    // The released tab is now an ordinary represented YouTube page. It may
    // have been unpinned by the user; playback must not repin it or open another tab.
    await run(worker, `chrome.tabs.update(${ownedTabId}, {pinned:false})`);
    const tabsBefore = await run(worker, "chrome.tabs.query({}).then(tabs => tabs.map(t => t.id).sort())");
    const result = await run(dashboard, "chrome.runtime.sendMessage({target:'background',type:'start-playback',playbackTarget:'tab'})");
    assert.equal(result?.ok, true, JSON.stringify(result));
    report.readopted = await until(async () => {
      const current = await sample();
      return current.background.playerTabId === ownedTabId && current.background.playerTabAdopted === true
        && !current.background.pagePlaybackByTab?.[ownedTabId] && current.background.playback?.playing === true
        && current.main?.player?.id === firstId && current.isolated?.overlay?.title === "Player-tab fixture" && current;
    }, "released tab to be readopted and play the queued track");
    const tabsAfter = await run(worker, "chrome.tabs.query({}).then(tabs => tabs.map(t => t.id).sort())");
    assert.deepEqual(tabsAfter, tabsBefore, "Playback opened a new tab");
    assert.equal((await run(worker, `chrome.tabs.get(${ownedTabId})`)).pinned, false, "The adopted tab was pinned");
    console.log("Readopted the released YouTube tab without opening or pinning another tab");
  }
  }
  report.result = "passed";
} catch (error) {
  report.result = "failed";
  report.error = error.message;
  process.exitCode = 1;
  console.error(error.message);
} finally {
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(`${report.result}: ${output}`);
  await call("Browser.close").catch(() => browser.kill());
  await exited.catch(() => {});
  const target = await realpath(profile);
  assert.ok(target === profile && dirname(target) === temp && basename(target).startsWith("tc-jukebox-spa-"));
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
