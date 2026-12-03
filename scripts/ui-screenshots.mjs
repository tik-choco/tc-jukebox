import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { connect, evaluate, until } from "./ui-cdp.mjs";
import { captureOverlayFixtures } from "./ui-glass-screenshots.mjs";
import { capturePlaybackFixtures, fixtureScript } from "./ui-playback-screenshots.mjs";

const [chromePath, extensionPath = "dist-dev", mode] = process.argv.slice(2);
if (!chromePath || (mode && !["--overlay-add-results", "--store"].includes(mode))) {
  throw new Error("Usage: node scripts/ui-screenshots.mjs <chrome.exe> [dist-dev] [--overlay-add-results|--store]");
}
const chrome = await realpath(chromePath);
const extension = await realpath(extensionPath);
const output = resolve(mode === "--store" ? "docs/store" : "ui-screenshots");
await mkdir(output, { recursive: true });
const profileRoot = await realpath(mode === "--overlay-add-results" ? "." : tmpdir());
const profile = await mkdtemp(join(profileRoot, "tc-jukebox-ui-"));
const browser = spawn(chrome, ["--headless", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking",
  "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND", "about:blank"],
{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
const exited = once(browser, "exit");
void exited.catch(() => {});
const call = connect(browser);
const run = (sessionId, expression) => evaluate(call, sessionId, expression);
let screenshotCount = 0;
const screenSize = (sessionId, width, height = 900) => call("Emulation.setDeviceMetricsOverride", {
  width, height, deviceScaleFactor: 1, mobile: false,
}, sessionId);

async function openPage(url, width, height, scheme) {
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  await call("Page.enable", {}, sessionId);
  await screenSize(sessionId, width, height);
  await call("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" },
  ] }, sessionId);
  await call("Network.enable", {}, sessionId);
  await call("Network.emulateNetworkConditions", {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
  }, sessionId);
  await call("Page.navigate", { url }, sessionId);
  await until(() => run(sessionId, "!!globalThis.chrome?.runtime?.id && document.readyState === 'complete' && !!document.querySelector('#app')?.children.length"), url);
  return { sessionId, targetId };
}

async function capture(sessionId, name, scheme, viewportOnly = false, filename = `${name}-${scheme}`) {
  await run(sessionId, "document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
  assert.equal(await run(sessionId, "getComputedStyle(document.documentElement).colorScheme"), scheme, `${name} did not apply ${scheme}`);
  const { cssContentSize, cssVisualViewport } = await call("Page.getLayoutMetrics", {}, sessionId);
  const width = Math.ceil(viewportOnly ? cssVisualViewport.clientWidth : cssContentSize.width);
  const height = Math.ceil(viewportOnly ? cssVisualViewport.clientHeight : cssContentSize.height);
  const { data } = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: !viewportOnly,
    ...(viewportOnly ? {} : { clip: { x: 0, y: 0, width, height, scale: 1 } }),
  }, sessionId);
  const path = join(output, `${filename}.png`);
  await writeFile(path, Buffer.from(data, "base64"));
  screenshotCount++;
  console.log(`${path} (${width} × ${height})`);
}

async function verifyWidth(sessionId, width, name) {
  await screenSize(sessionId, width);
  const actual = await run(sessionId, "document.documentElement.scrollWidth");
  assert.ok(actual <= width, `${name} overflows at ${width}px: ${actual}px`);
}

async function verifyGlass(sessionId, selector) {
  const filter = await run(sessionId, `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backdropFilter`);
  assert.match(filter, /blur\(/, `${selector} must use its glass material`);
}

async function verifyBrand(sessionId, scheme, selector, variant) {
  const actual = await run(sessionId, `(() => {
    const visible = [...document.querySelectorAll(${JSON.stringify(selector)} + " .brand-logo")].filter(svg => svg.getClientRects().length);
    return visible.map(svg => ({
      variant: svg.classList.contains("brand-logo--mark") ? "mark" : "wordmark",
      role: svg.getAttribute("role"),
      label: svg.getAttribute("aria-label"),
      colors: [...svg.querySelectorAll("stop")].map(stop => getComputedStyle(stop).stopColor),
    }));
  })()`);
  const colors = scheme === "dark" ? ["rgb(255, 51, 204)", "rgb(255, 140, 0)"] : ["rgb(217, 27, 155)", "rgb(242, 100, 25)"];
  assert.deepEqual(actual, [{ variant, role: "img", label: "TC Jukebox", colors }]);
  if (selector === "h1") {
    const { nodes } = await call("Accessibility.getFullAXTree", {}, sessionId);
    assert.ok(nodes.some(node => node.role.value === "heading" && node.name?.value === "TC Jukebox"), "Brand heading must have an accessible name");
  }
}

async function verifyDialog(sessionId, scheme) {
  await run(sessionId, "location.hash = 'settings/advanced'");
  await until(() => run(sessionId, "document.querySelector('[role=tablist][aria-label=\"設定\"] [aria-selected=true]')?.textContent === '詳細'"), "advanced settings tab");
  const opener = "document.querySelector('.danger-zone button')";
  await run(sessionId, `${opener}.focus(); ${opener}.click();`);
  assert.equal(await run(sessionId, "document.activeElement?.textContent"), "キャンセル");
  assert.equal(await run(sessionId, "document.querySelector('dialog[open] button.danger')?.textContent"), "すべて消去する");
  await verifyGlass(sessionId, "dialog[open]");
  assert.equal(await run(sessionId, "getComputedStyle(document.querySelector('.sidebar')).backdropFilter"), "none", "Sidebar must be opaque under a modal");
  await capture(sessionId, "dashboard-dialog", scheme, true);
  const escape = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
  await call("Input.dispatchKeyEvent", { ...escape, type: "rawKeyDown" }, sessionId);
  await call("Input.dispatchKeyEvent", { ...escape, type: "keyUp" }, sessionId);
  await until(() => run(sessionId, `!document.querySelector('dialog[open]') && document.activeElement === ${opener}`), "Escape and focus restoration");
}

async function captureQueue(origin, scheme) {
  const dashboard = await openPage(`${origin}/dashboard.html`, 1280, 900, scheme);
  const { sessionId } = dashboard;
  try {
    const tracks = ["静かな午後", "夜の散歩", "朝の光"].map((title, index) => ({
      id: `yt:dummyVid00${index + 1}`, youtubeId: `dummyVid00${index + 1}`, title,
      artist: "ローカルの表示用アーティスト", tags: [],
    }));
    const reply = await run(sessionId, `(async () => {
      const send = message => chrome.runtime.sendMessage({ target: 'background', ...message });
      const existing = await send({ type: 'queue-state' });
      return existing?.queue?.length ? existing : send({ type: 'queue-add', tracks: ${JSON.stringify(tracks)} });
    })()`);
    assert.equal(reply?.ok, true, reply?.error);
    const trigger = `document.querySelector('.dashboard-player-bar button[aria-label="再生キューを開く"]')`;
    const dialog = `document.querySelector('dialog[open][aria-label="再生キュー"]')`;
    await until(() => run(sessionId, `!!${trigger} && !${trigger}.disabled`), "queue button");
    await run(sessionId, `${trigger}.focus(); ${trigger}.click()`);
    await until(() => run(sessionId, `!!${dialog}?.textContent.includes('夜の散歩')`), "populated playback queue");
    const orderAt = index => `${dialog}.querySelectorAll('[data-action="select"]')[${index}]`;
    await run(sessionId, `${dialog}.querySelector('[data-action="up"][data-index="2"]').click()`);
    await until(() => run(sessionId, `${orderAt(1)}?.textContent.startsWith('朝の光')`), "moving a track up");
    assert.equal(await run(sessionId, `${orderAt(0)}?.getAttribute('aria-current')`), "true");
    await run(sessionId, `${dialog}.querySelector('[data-action="down"][data-index="1"]').click()`);
    await until(() => run(sessionId, `${orderAt(1)}?.textContent.startsWith('夜の散歩')`), "restoring queue order");
    await verifyGlass(sessionId, 'dialog[open][aria-label="再生キュー"]');
    await capture(sessionId, "dashboard-queue", scheme, true);
    await verifyWidth(sessionId, 320, "queue");
    await capture(sessionId, "dashboard-queue-compact", scheme, true);
  } finally {
    await call("Target.closeTarget", { targetId: dashboard.targetId });
  }
}

async function verifyAccessibility(sessionId, scheme) {
  await call("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value: scheme }, { name: "prefers-contrast", value: "more" },
  ] }, sessionId);
  assert.equal(await run(sessionId, `(() => {
    const style = getComputedStyle(document.documentElement);
    const color = name => style.getPropertyValue(name).trim();
    return color("--color-outline-variant") === color("--color-on-surface") && color("--color-on-surface-variant") === color("--color-on-surface");
  })()`), true, "High-contrast colors were not applied");
  assert.equal(await run(sessionId, `(() => {
    const sidebar = document.querySelector(".sidebar");
    return !sidebar || getComputedStyle(sidebar).backdropFilter === "none";
  })()`), true, "High contrast must remove backdrop filtering");
  assert.equal(await run(sessionId, `[...document.querySelectorAll('.brand-logo')].every(logo => getComputedStyle(logo).filter === 'none')`), true,
    "High contrast must remove the brand glow");
  await call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, sessionId);
  assert.equal(await run(sessionId, "matchMedia('(pointer: coarse)').matches"), true);
  const undersized = await run(sessionId, `[...document.querySelectorAll('button')].filter(button => {
    const rect = button.getBoundingClientRect();
    return button.getClientRects().length && (rect.width < 48 || rect.height < 48);
  }).map(button => button.textContent)`);
  assert.deepEqual(undersized, [], "Touch buttons must be at least 48px in both dimensions");
}

async function captureStore(origin, seed) {
  const scheme = "light";
  const dashboard = seed.sessionId;
  const save = (session, name) => capture(session, name, scheme, true, name);
  const openTab = async (label, selector) => {
    await run(dashboard, `[...document.querySelectorAll('nav button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
    await until(() => run(dashboard, `document.querySelector('h1')?.textContent === ${JSON.stringify(label)} && !!document.querySelector(${JSON.stringify(selector)})`), label);
  };
  await openTab("プレイリスト", ".playlist-select");
  await save(dashboard, "playlists");

  // Simulate received recommendations in the dashboard only. The background stays offline.
  const { library } = await run(dashboard, "chrome.storage.local.get('library')");
  const recommendations = library.map(({ track }, index) => ({
    track, score: 0.96 - index * 0.07, likedBy: 3 - index, reasons: ["好みに近いタグ"],
  }));
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  try {
    await screenSize(sessionId, 1280, 800);
    await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, sessionId);
    await call("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      const get = chrome.storage.local.get.bind(chrome.storage.local);
      chrome.storage.local.get = async keys => {
        const data = await get(keys);
        return keys === undefined ? { ...data, consent: { ...data.consent, global: 'receive' },
          recommendations: ${JSON.stringify(recommendations)} } : data;
      };
    })()` }, sessionId);
    await call("Page.navigate", { url: `${origin}/dashboard.html` }, sessionId);
    await until(() => run(sessionId, "[...document.querySelectorAll('nav button')].some(button => button.textContent === 'おすすめ')"), "dashboard navigation");
    await run(sessionId, "[...document.querySelectorAll('nav button')].find(button => button.textContent === 'おすすめ').click()");
    await until(() => run(sessionId, "document.querySelectorAll('.track-row .reasons').length === 3"), "fixture recommendations");
    await save(sessionId, "recommendations");
  } finally {
    await call("Target.closeTarget", { targetId });
  }

  const popupData = await run(dashboard, "chrome.runtime.sendMessage({ target: 'background', type: 'popup-state' })");
  const panel = await openPage(`${origin}/player.html`, 1280, 800, scheme);
  try {
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: fixtureScript(popupData, false, "", { title: "静かな午後", artist: "架空のアーティスト" }),
    }, panel.sessionId);
    await call("Page.reload", {}, panel.sessionId);
    await until(() => run(panel.sessionId, "document.querySelector('.playback-button--primary')?.getAttribute('aria-pressed') === 'true'"), "side panel playback");
    await run(panel.sessionId, `Object.assign(document.body.style, {
      background: 'linear-gradient(135deg, #fff3f9, #bfa4dc)',
    }); Object.assign(document.querySelector('#app').style, {
      width: '400px', marginLeft: 'auto', background: 'var(--color-background)',
    })`);
    await save(panel.sessionId, "side-panel");
  } finally {
    await call("Target.closeTarget", { targetId: panel.targetId });
  }

  const overlay = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId: overlaySession } = await call("Target.attachToTarget", { targetId: overlay.targetId, flatten: true });
  try {
    await screenSize(overlaySession, 1280, 800);
    await run(overlaySession, "document.documentElement.style.colorScheme = 'light'; document.body.style.background = 'linear-gradient(135deg, #fff3f9, #bfa4dc)';");
    await run(overlaySession, fixtureScript(popupData, true, "", { title: "静かな午後", artist: "架空のアーティスト" }));
    await run(overlaySession, await readFile(join(extension, "overlay.js"), "utf8"));
    await until(() => run(overlaySession, "globalThis.fixtureRoot?.querySelector('.playback-button--primary')"), "mini player controls");
    await save(overlaySession, "mini-player");
  } finally {
    await call("Target.closeTarget", { targetId: overlay.targetId });
  }
}

async function captureAll() {
  const { product } = await call("Browser.getVersion");
  const { id } = await call("Extensions.loadUnpacked", { path: extension });
  const origin = `chrome-extension://${id}`;
  const seed = await openPage(`${origin}/dashboard.html`, 1280, mode === "--store" ? 800 : 900, "light");
  if (mode === "--store") {
    await until(() => run(seed.sessionId, "document.querySelector('h1')?.textContent === 'はじめに'"), "first-run onboarding");
    await capture(seed.sessionId, "welcome", "light", true, "welcome");
  }
  // This disposable profile records a local-only choice so onboarding doesn't obscure each page.
  const seeded = await run(seed.sessionId, `chrome.runtime.sendMessage({
    target: "background", type: "consent-update", global: "off", autoImport: false, allSites: false
  })`);
  assert.equal(seeded?.ok, true, "Could not configure the disposable profile for offline use");
  const dashboardPlayer = await run(seed.sessionId, "chrome.runtime.sendMessage({ target: 'background', type: 'popup-state' })");
  assert.ok(dashboardPlayer?.ok && dashboardPlayer.state && dashboardPlayer.settings && !dashboardPlayer.state.current,
    "The real dashboard must receive the existing player state before fixture injection");
  const popupSeed = await openPage(`${origin}/popup.html`, 360, 900, "light");
  const popupData = await run(popupSeed.sessionId, "chrome.runtime.sendMessage({ target: 'background', type: 'popup-state' })");
  assert.ok(popupData?.ok && popupData.state && popupData.settings, "Could not obtain local playback fixture settings");
  popupData.playlists = [{ id: "00000000-0000-4000-8000-000000000001", name: "午後のプレイリスト", trackCount: 3 }];
  await call("Target.closeTarget", { targetId: popupSeed.targetId });
  await run(seed.sessionId, `(() => {
    const now = Date.now();
    const tracks = ["静かな午後", "夜の散歩", "朝の光"].map((title, index) => ({
      id: 'yt:dummyVid00' + (index + 1), youtubeId: 'dummyVid00' + (index + 1), title,
      artist: ${JSON.stringify(mode === "--store" ? "架空のアーティスト" : "ローカルの表示用アーティスト")}, tags: index === 1 ? ["ambient", "chill"] : ["chill"],
    }));
    const playlist = { id: "00000000-0000-4000-8000-000000000001", name: "午後のプレイリスト",
      tracks, createdAt: now, updatedAt: now, visibility: "private" };
    const songId = 'ai:' + 'a'.repeat(64);
    return chrome.storage.local.get("settings").then(({ settings }) => chrome.storage.local.set({
      settings: { ...settings, theme: "neon", appearance: "system" },
      library: tracks.map((track, index) => ({ track, liked: index !== 1, disliked: false,
        plays: 12 - index * 4, skips: 0, addedAt: now - index * 86400000, lastPlayedAt: now - index * 3600000,
        shared: false, metadataPermission: "manual", metaCheckedAt: now })),
      playlists: { items: { [playlist.id]: playlist }, deleted: {}, prunedBefore: 0 },
      aiSongs: { items: { [songId]: { id: songId, title: "雨上がりのメロディ", prompt: "",
        model: "dummy-model", mime: "audio/wav", bytes: 44, partId: 'f:' + 'a'.repeat(64),
        createdAt: now, updatedAt: now, visibility: "private" } }, deleted: {} },
    }));
  })()`);
  if (mode === "--store") {
    await captureStore(origin, seed);
    await call("Target.closeTarget", { targetId: seed.targetId });
    return;
  }
  await call("Target.closeTarget", { targetId: seed.targetId });
  console.log(`${product}; offline extension ${id}`);
  const pages = [
    ["welcome", "はじめに"],
    ["home", "ホーム"],
    ["playlists", "プレイリスト"],
    ["library", "ライブラリ"], ["recommendations", "おすすめ"], ["friends", "フレンド"],
    ["mixes", "ミックス"], ["ai-composition", "AI で作曲"],
    ["peers", "ピア"], ["taste-map", "好みマップ"], ["settings", "設定"],
  ];
  for (const scheme of ["light", "dark"]) {
    const dashboard = await openPage(`${origin}/dashboard.html`, 1280, 900, scheme);
    for (const [name, label] of pages) {
      await run(dashboard.sessionId, `Array.from(document.querySelectorAll('nav button')).find(button => button.textContent === ${JSON.stringify(label)})?.click()`);
      await until(() => run(dashboard.sessionId, `document.querySelector('h1')?.textContent === ${JSON.stringify(label)}`), label);
      await capture(dashboard.sessionId, `dashboard-${name}`, scheme);
      if (name === "library") {
        await run(dashboard.sessionId, "document.querySelector('#library-search').focus()");
        await call("Input.insertText", { text: "午後" }, dashboard.sessionId);
        await until(() => run(dashboard.sessionId, `document.querySelector('#library-search')?.value === '午後' &&
          document.querySelectorAll('.track-row').length === 1`), "filtered library search");
        await capture(dashboard.sessionId, "dashboard-library-search", scheme);
        await verifyWidth(dashboard.sessionId, 320, "library search");
        await screenSize(dashboard.sessionId, 1280);
        await run(dashboard.sessionId, "document.querySelector('#library-search').focus(); document.querySelector('#library-search').select()");
        await call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, dashboard.sessionId);
        await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, dashboard.sessionId);
        await until(() => run(dashboard.sessionId, "document.querySelectorAll('.track-row').length === 3"), "cleared library search");
        await verifyBrand(dashboard.sessionId, scheme, ".brand", "wordmark");
        await verifyGlass(dashboard.sessionId, ".sidebar");
        await capture(dashboard.sessionId, "dashboard-sidebar", scheme);
        await verifyWidth(dashboard.sessionId, 320, name);
        await verifyBrand(dashboard.sessionId, scheme, ".brand", "mark");
        await capture(dashboard.sessionId, "dashboard-compact", scheme);
        await screenSize(dashboard.sessionId, 1280);
        await run(dashboard.sessionId, "document.querySelector('.playlist-picker > button').click()");
        await until(() => run(dashboard.sessionId, "!!document.querySelector('.playlist-menu')"), "playlist menu");
        await verifyGlass(dashboard.sessionId, ".playlist-menu");
        await capture(dashboard.sessionId, "dashboard-menu", scheme);
        await run(dashboard.sessionId, "[...document.querySelectorAll('.playlist-menu button')].find(button => button.textContent === '閉じる').click()");
        await run(dashboard.sessionId, "[...document.querySelectorAll('.track-row button')].find(button => button.textContent === '削除').click()");
        await until(() => run(dashboard.sessionId, "!!document.querySelector('.playlist-undo')"), "undo snackbar");
        await verifyGlass(dashboard.sessionId, ".playlist-undo");
        await capture(dashboard.sessionId, "dashboard-snackbar", scheme);
        await run(dashboard.sessionId, "[...document.querySelectorAll('.playlist-undo button')].find(button => button.textContent === '元に戻す').click()");
      }
      if (name === "playlists") {
        await run(dashboard.sessionId, `[...document.querySelectorAll('button')].find(button => button.textContent === 'スマートプレイリストを作成').click()`);
        await until(() => run(dashboard.sessionId, "!!document.querySelector('.smart-playlist-editor')"), "smart playlist editor");
        await capture(dashboard.sessionId, "dashboard-smart-playlist-editor", scheme);
        await verifyWidth(dashboard.sessionId, 320, "smart playlist editor");
        await run(dashboard.sessionId, `[...document.querySelectorAll('.smart-playlist-editor button')].find(button => button.textContent === 'キャンセル').click()`);
      }
      await verifyWidth(dashboard.sessionId, 640, name);
      await verifyWidth(dashboard.sessionId, 320, name);
      if (name === "settings") {
        await screenSize(dashboard.sessionId, 1280);
        await verifyDialog(dashboard.sessionId, scheme);
        await verifyAccessibility(dashboard.sessionId, scheme);
      }
      await screenSize(dashboard.sessionId, 1280);
    }
    await call("Target.closeTarget", { targetId: dashboard.targetId });
    for (const [name, file] of [["popup", "popup.html"], ["panel", "player.html"]]) {
      const page = await openPage(`${origin}/${file}`, 320, 900, scheme);
      if (name === "popup") {
        await until(() => run(page.sessionId, "!!document.querySelector('#playlists-heading')"), "popup playlists");
      }
      await verifyWidth(page.sessionId, 320, name);
      await verifyBrand(page.sessionId, scheme, "h1", "wordmark");
      await capture(page.sessionId, name, scheme);
      await verifyAccessibility(page.sessionId, scheme);
      await call("Target.closeTarget", { targetId: page.targetId });
    }
    await captureOverlayFixtures({ call, run, capture, screenSize, extension, scheme });
    await capturePlaybackFixtures({ call, run, capture, screenSize, extension, origin, output, scheme, popupData });
  }
  for (const scheme of ["light", "dark"]) await captureQueue(origin, scheme);
  console.log("Responsive widths verified: dashboard 640px / 320px, popup and panel 320px");
  console.log("High contrast and 48px touch targets verified in all three extension surfaces");
  console.log("Brand variants, accessible headings and theme gradient colors verified");
  console.log("Confirmation verified: danger style, initial focus, Escape, restored focus");
  console.log("Glass verified on sidebar, open dialog, menu and undo snackbar; real overlay captured on 3 local backgrounds and with reduced transparency");
  console.log("Playback lighting captured on all four surfaces with 3 generated local artworks in both themes; accessibility media and compact/preview player bar verified");
  console.log("Player state route, single-request artwork reuse, 48px touch playback controls, invalid/missing artwork suppression and 960/800/640/320px measured player-bar clearance verified");
  console.log("Playback queue populated through background messaging and captured at 1280px and 320px in both themes");
  console.log("Home shelves, filtered library search and smart playlist editor captured offline in both themes; 320px layouts verified");
  console.log("Now Playing and panel lyrics captured offline in both themes; 320px, plain and missing lyrics, active line and seek verified");
  console.log(`Saved ${screenshotCount} screenshots to ${output}`);
}

try {
  if (mode === "--overlay-add-results") {
    await captureOverlayFixtures({ call, run, capture, screenSize, extension, scheme: "light", addResultsOnly: true });
  } else {
    await captureAll();
  }
} finally {
  await call("Browser.close").catch(() => browser.kill());
  await exited.catch(() => {});
  const target = await realpath(profile);
  assert.ok(target === profile && dirname(target) === profileRoot && basename(target).startsWith("tc-jukebox-ui-"));
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
