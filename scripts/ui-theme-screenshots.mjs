import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { connect, evaluate, until } from "./ui-cdp.mjs";
import { fixtureScript } from "./ui-playback-screenshots.mjs";

const [chromePath, extensionPath = "dist", mode = "after"] = process.argv.slice(2);
const compareLegacy = process.argv.includes("--compare");
assert.ok(chromePath && ["before", "after"].includes(mode),
  "Usage: node scripts/ui-theme-screenshots.mjs <chrome.exe> [dist] [before|after] [--compare]");
const chrome = await realpath(chromePath);
const extension = await realpath(extensionPath);
const output = resolve("ui-screenshots", "theme", mode);
await mkdir(output, { recursive: true });
const profileRoot = await realpath(tmpdir());
const profile = await mkdtemp(join(profileRoot, "tc-jukebox-theme-"));
const browser = spawn(chrome, ["--headless", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  "--host-resolver-rules=MAP * ~NOTFOUND", "about:blank"],
{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
const exited = once(browser, "exit");
void exited.catch(() => {});
const call = connect(browser);
const run = (sessionId, expression) => evaluate(call, sessionId, expression);
const presetThemeIds = ["standard", "neon", "miami-neon-86", "new-york-concrete", "los-angeles-92",
  "san-francisco-fog", "las-vegas-jackpot", "los-angeles-money", "miami-sunset", "mint-night", "peach-sky"];
const themeSettings = {
  ...Object.fromEntries(presetThemeIds.map(theme => [theme, { theme, appearance: "system", customThemes: [] }])),
  custom: { theme: "custom-10000000-0000-4000-8000-000000000001", appearance: "system", customThemes: [{
    id: "custom-10000000-0000-4000-8000-000000000001", name: "静かな緑", accent: "#687a45", surface: "#b0a38b",
  }] },
};
const tracks = {
  ja: { title: "雨上がりの空を見ながら、まだ名前のない街までゆっくり歩く", artist: "演奏者の表示を確かめるための架空のアーティスト" },
  en: { title: "The Very Long Story of a Quiet Afternoon and the UninterruptedJourneyAcrossTheEntireHorizon",
    artist: "The International Ensemble With an Unusually Long Artist Name" },
};
const ready = "document.readyState === 'complete' && !!document.querySelector('#app')?.children.length";
const settle = "document.fonts.ready.then(() => new Promise(resolve => setTimeout(resolve, 100)))";
const captures = [];
const comparisons = [];
const surfaces = [];
const contrastChecks = [];
const appearanceSwatches = {};
const expectedColors = {
  standard: { light: ["#2563eb", "#f6f6f7"], dark: ["#8ab4f8", "#121214"] },
  "miami-neon-86": { light: ["#d81b7a", "#fff5fa"], dark: ["#ff2e97", "#120a2a"] },
  "new-york-concrete": { light: ["#44596b", "#f1f2f3"], dark: ["#7c96ab", "#1e2226"] },
  "los-angeles-92": { light: ["#b85f0e", "#f8efdd"], dark: ["#e8892b", "#141210"] },
  "san-francisco-fog": { light: ["#3f6b80", "#eef3f5"], dark: ["#7fa3b5", "#141c22"] },
  "las-vegas-jackpot": { light: ["#9a6f00", "#fff9e8"], dark: ["#ffc72c", "#0d0b0b"] },
  "los-angeles-money": { light: ["#3d7a27", "#f4f7f2"], dark: ["#6db84f", "#16181a"] },
  "miami-sunset": { light: ["#c81e70", "#fff3ea"], dark: ["#f0338d", "#1a0b2e"] },
  "mint-night": { light: ["#18a862", "#f4f7f5"], dark: ["#24d17f", "#111413"] },
  "peach-sky": { light: ["#e0609a", "#fff7f2"], dark: ["#f984b6", "#141218"] },
};

function media(sessionId, scheme, extra = []) {
  return call("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }, ...extra,
  ] }, sessionId);
}

async function attach(targetId) {
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  await call("Page.enable", {}, sessionId);
  return sessionId;
}

async function tab(url, scheme, width, height = 900, fixture) {
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const sessionId = await attach(targetId);
  await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  await media(sessionId, scheme);
  if (url) {
    if (fixture) await call("Page.addScriptToEvaluateOnNewDocument", { source: fixture }, sessionId);
    await call("Page.navigate", { url }, sessionId);
    await until(() => run(sessionId, ready), url);
  }
  return { sessionId, targetId };
}

async function capture(sessionId, name) {
  if (name.endsWith("-spotify-details")) {
    // Unpacked extension IDs depend on their filesystem path. Keep this display-only fixture reproducible.
    await run(sessionId, `document.querySelector('.spotify-details input[readonly]').value =
      'https://tc-jukebox-fixture.chromiumapp.org/spotify'`);
  }
  await run(sessionId, settle);
  const { data } = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
  const path = join(output, `${name}.png`);
  await writeFile(path, Buffer.from(data, "base64"));
  captures.push(path);
  console.log(path);
  if (compareLegacy && mode === "after" && /^(dashboard|panel|mini-player|popup)-(standard|neon)-/.test(name)
    && !name.endsWith("-zoom150")) {
    const before = await readFile(resolve("ui-screenshots", "theme", "before", `${name}.png`));
    // Chrome decodes both PNGs into RGBA pixels so compression metadata cannot hide a visual change.
    const difference = await run(sessionId, `(async () => {
      const decode = source => new Promise((resolve, reject) => {
        const image = new Image(); image.onload = () => {
          const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
          const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
          resolve({width:image.width,height:image.height,pixels:context.getImageData(0,0,image.width,image.height).data});
        }; image.onerror = reject; image.src = source;
      });
      const [before, after] = await Promise.all([decode('data:image/png;base64,${before.toString("base64")}'),
        decode('data:image/png;base64,${data}')]);
      if (before.width !== after.width || before.height !== after.height) return {dimensionsMatch:false};
      let changedPixels = 0; const bounds = [before.width,before.height,0,0];
      for (let index=0; index<before.pixels.length; index+=4) {
        if (before.pixels.subarray(index,index+4).some((value,channel) => value !== after.pixels[index+channel])) {
          changedPixels++; const x=(index/4)%before.width, y=Math.floor(index/4/before.width);
          bounds[0]=Math.min(bounds[0],x); bounds[1]=Math.min(bounds[1],y);
          bounds[2]=Math.max(bounds[2],x); bounds[3]=Math.max(bounds[3],y);
        }
      }
      return {dimensionsMatch:true,changedPixels,bounds:changedPixels ? bounds : null};
    })()`);
    comparisons.push({ name, ...difference });
    console.log("Legacy screenshot comparison", name, difference);
  }
}

function appearance(sessionId, root = "document.documentElement", palette = root) {
  return run(sessionId, `(() => {
    const element = ${root}; const style = getComputedStyle(${palette});
    return { theme: element.getAttribute('data-theme'), appearance: element.getAttribute('data-appearance'), scheme: style.colorScheme,
      primary: style.getPropertyValue('--color-primary').trim(), background: style.getPropertyValue('--color-background').trim() };
  })()`);
}

async function popup(origin, controller, data, scheme, theme, language, full, checkLive) {
  // Chrome allocates this target from its action button, including its native size cap.
  await until(() => run(controller, "chrome.action.openPopup().then(() => true, () => false)"), "opening native action popup");
  const target = await until(async () => (await call("Target.getTargets")).targetInfos
    .find(item => item.url === `${origin}/popup.html`), "native action popup");
  const sessionId = await attach(target.targetId);
  try {
    await media(sessionId, scheme);
    await until(() => run(sessionId, "!!document.querySelector('#playlists-heading, #quick-settings')"), "popup ready");
    const track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", tags: [], ...tracks[language] };
    await run(sessionId, `(() => {
      const original = chrome.runtime.sendMessage.bind(chrome.runtime);
      const fixture = ${JSON.stringify({ ...data, playlists: [
        { id: "fixture-playlist", name: tracks[language].title, trackCount: 12 },
        { id: "fixture-empty", name: "空のプレイリスト", trackCount: 0 },
      ], state: { ...data.state, current: { track, liked: true, likedBy: 1 },
        playing: true, position: 64, duration: 240, queueIndex: 0, queueLength: 2 } })};
      chrome.runtime.sendMessage = request => request.type === 'popup-state' ? Promise.resolve(fixture) : original(request);
      return chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({
        settings: {...settings, qaPopupFixture: ${JSON.stringify(`${scheme}-${theme}-${language}`)}}
      }));
    })()`);
    await until(() => run(sessionId, `document.querySelector('.title')?.textContent === ${JSON.stringify(track.title)}`), "fixture track");
    await until(async () => (await appearance(sessionId)).scheme === scheme, "popup appearance");
    await run(sessionId, settle);
    const measure = `(() => {
      const {clientWidth, scrollWidth, scrollHeight} = document.documentElement;
      const controls = [...document.querySelectorAll('.controls button')].map(button => button.offsetTop);
      return {width:innerWidth,height:innerHeight,clientWidth,scrollWidth,scrollHeight,controlRows:new Set(controls).size,
        playlistRowHeights:[...document.querySelectorAll('.playlist-row')].map(button => Math.round(button.getBoundingClientRect().height))};
    })()`;
    const initial = await run(sessionId, measure);
    console.log(`Native popup ${mode} ${theme} ${scheme} ${language}`, initial);
    assert.ok(initial.height <= 600 && initial.width <= 800);
    if (mode === "after") {
      assert.ok(initial.width >= 360, "Chrome shrank the popup below the intended width");
      assert.equal(initial.scrollWidth, initial.clientWidth, "Native popup must not scroll sideways");
      assert.equal(initial.controlRows, 1, "Playback controls should fit on one row at the preferred width");
    }
    if (theme === "peach-sky") await checkPeachPlayback(sessionId, "document.documentElement", scheme, "popup");
    await capture(sessionId, `popup-${theme}-${scheme}-${language}`);
    if (full) {
      for (const section of ["privacy-settings", "spotify-details"]) {
        if (!await run(sessionId, `!!document.querySelector('.${section}')`)) continue;
        await run(sessionId, `(() => {
          const details = document.querySelector('.${section}');
          if (!details.open) details.querySelector('summary').click();
          details.scrollIntoView({block:'start'});
        })()`);
        const opened = await run(sessionId, measure);
        if (mode === "after") assert.equal(opened.scrollWidth, opened.clientWidth, `${section} must not scroll sideways`);
        await capture(sessionId, `popup-${theme}-${scheme}-${language}-${section}`);
      }
      if (mode === "after") {
        await run(sessionId, "document.documentElement.style.fontSize = '150%'");
        await run(sessionId, settle);
        const large = await run(sessionId, measure);
        assert.equal(large.scrollWidth, large.clientWidth, "Large text must not cause horizontal scrolling");
        const bottomReachable = await run(sessionId, `(() => {
          const end = document.querySelector('.destinations');
          end.scrollIntoView({block:'end'});
          return Math.ceil(end.getBoundingClientRect().bottom) <= innerHeight;
        })()`);
        assert.equal(bottomReachable, true, "Bottom controls must remain reachable with large text");
        await run(sessionId, "document.documentElement.style.removeProperty('font-size')");
      }
    }
    if (checkLive) await checkLive(sessionId);
    return appearance(sessionId);
  } finally {
    await run(sessionId, "window.close()").catch(() => {});
    await until(async () => !(await call("Target.getTargets")).targetInfos
      .some(item => item.targetId === target.targetId), "closing native action popup");
  }
}

async function overlay(bundle, data, settings, scheme) {
  const page = await tab(null, scheme, 960, 720);
  const { sessionId } = page;
  const frameId = (await call("Page.getFrameTree", {}, sessionId)).frameTree.frame.id;
  await call("Page.setDocumentContent", { frameId,
    html: `<!doctype html><html style="color-scheme:${scheme}"><meta charset="utf-8"><title>Local overlay fixture</title>
      <body style="margin:0;min-height:100vh;background:linear-gradient(145deg,#e5e2df,#5d686a);font:16px system-ui">
      <p style="margin:24px;padding:16px;background:white;color:#202020;display:inline-block">ローカル表示テスト</p></body></html>` }, sessionId);
  await run(sessionId, `(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(options) {
      const root = attach.call(this, options);
      if (this.hasAttribute('data-tc-jukebox-player')) globalThis.fixtureRoot = root;
      return root;
    };
    chrome.runtime = { id: 'theme-fixture', getURL: path => path, sendMessage: async () => ({ok:true,playlists:[]}),
      onMessage: {addListener(){}, removeListener(){}},
      connect: () => ({postMessage() {},onMessage:{addListener: listener => globalThis.fixtureReceive = listener},onDisconnect:{addListener(){}}}) };
    chrome.storage = { local: {get: async () => ({settings:${JSON.stringify(settings)}})},
      onChanged: {addListener: listener => (globalThis.fixtureStorageListeners ??= []).push(listener), removeListener() {}} };
    globalThis.fixtureSettings = settings => fixtureStorageListeners.forEach(listener => listener({settings:{newValue:settings}}, 'local'));
  })()`);
  await run(sessionId, bundle);
  await until(() => run(sessionId, "typeof fixtureReceive === 'function'"), "overlay connection");
  await run(sessionId, `fixtureReceive({ type:'state', overlayUi:{x:120,y:110,minimized:false}, state:${JSON.stringify({
    ...data.state, volume: 65, playing: false, position: 64, duration: 240, queueIndex: 0, queueLength: 2,
    overlayEnabled: true, allSitesEnabled: true,
    current: { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "静かな午後", artist: "ローカルの表示用アーティスト", tags: [] },
      liked: true, likedBy: 1 },
  })} })`);
  await until(() => run(sessionId, "!!fixtureRoot.querySelector('.player') && !fixtureRoot.querySelector('.player').hidden"), "visible overlay");
  return page;
}

async function checkPopupZoom(origin, scheme) {
  // A regular target supports metrics override and Chrome's tab zoom API.
  const page = await tab(`${origin}/popup.html`, scheme, 320, 510);
  const { sessionId } = page;
  try {
    await until(() => run(sessionId, "!!document.querySelector('#playlists-heading')"), "compact popup playlists");
    await run(sessionId, `(async () => {
      const tab = await chrome.tabs.getCurrent();
      await chrome.tabs.setZoomSettings(tab.id, { scope: 'per-tab' });
      await chrome.tabs.setZoom(tab.id, 1.5);
    })()`);
    await run(sessionId, settle);
    const zoom = await run(sessionId, `(async () => {
      const end = document.querySelector('.destinations');
      end.scrollIntoView({block:'end'});
      const root = document.documentElement;
      const tab = await chrome.tabs.getCurrent();
      return {zoom: await chrome.tabs.getZoom(tab.id), pixelRatio: devicePixelRatio,
        clientWidth:root.clientWidth, scrollWidth:root.scrollWidth, viewHeight:innerHeight,
        footerBottom:end.getBoundingClientRect().bottom};
    })()`);
    console.log(`Popup ${scheme} at browser zoom`, zoom);
    assert.equal(zoom.zoom, 1.5);
    assert.equal(zoom.scrollWidth, zoom.clientWidth, "Horizontal scrolling at 150% browser zoom");
    assert.ok(zoom.footerBottom <= zoom.viewHeight + 1, "Popup footer unreachable at 150% browser zoom");
    await capture(sessionId, `popup-standard-${scheme}-zoom150`);
  } finally {
    await call("Target.closeTarget", { targetId: page.targetId });
  }
}

async function checkLiveAppearance(sessionId, root, update, name) {
  const check = (theme, scheme) => until(async () => {
    const state = await appearance(sessionId, root);
    if (state.theme !== theme || state.scheme !== scheme || state.appearance !== scheme) return false;
    if (theme === "standard") {
      assert.deepEqual([state.primary, state.background], expectedColors.standard[scheme], name);
    }
    return true;
  }, `${name} live ${theme} ${scheme}`);
  await media(sessionId, "dark");
  await check("standard", "dark");
  await update({ ...themeSettings.standard, appearance: "light" });
  await check("standard", "light");
  await media(sessionId, "light");
  await update({ ...themeSettings.standard, appearance: "dark" });
  await check("standard", "dark");
  await update({ ...themeSettings.custom, appearance: "light" });
  await check("custom", "light");
  await media(sessionId, "light");
  await media(sessionId, "dark");
  await check("custom", "light");
  await update(themeSettings.standard);
  await check("standard", "dark");
  await media(sessionId, "light");
  await check("standard", "light");
}

async function checkThemePicker(page) {
  const { sessionId } = page;
  await run(sessionId, `document.querySelector('input[name="appearance-theme"][value="standard"]').focus()`);
  const key = async (name, code) => {
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code }, sessionId);
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code }, sessionId);
  };
  const checked = theme => until(() => run(sessionId, `(() => {
    const input = document.querySelector('input[name="appearance-theme"]:checked');
    return input?.value === ${JSON.stringify(theme)} && document.documentElement.dataset.theme === ${JSON.stringify(theme)}
      && input.getAttribute('aria-disabled') !== 'true';
  })()`), `keyboard selection ${theme}`);
  for (const theme of Object.keys(themeSettings).filter(id => id !== "standard" && id !== "custom")) {
    await key("ArrowRight", 39);
    await checked(theme);
    assert.equal(await run(sessionId, "document.activeElement?.value"), theme, "Arrow selection must retain focus");
  }
  await key("ArrowRight", 39);
  await checked("standard");
  await key("ArrowLeft", 37);
  await checked(presetThemeIds.at(-1));
  await key("Home", 36);
  await checked("standard");
  await key("End", 35);
  await checked(presetThemeIds.at(-1));
  await call("Emulation.setDeviceMetricsOverride", { width: 360, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await until(() => run(sessionId, "!document.querySelector('.status.snackbar')?.textContent"), "theme saved notice cleared");
  await run(sessionId, `(() => {
    document.querySelector('.appearance-settings').scrollIntoView({block:'start'});
    window.scrollBy(0, -document.querySelector('.sidebar').getBoundingClientRect().height - 8);
  })()`);
  await run(sessionId, settle);
  const compact = await run(sessionId, `(() => {
    const root = document.documentElement, grid = document.querySelector('.theme-grid');
    const rows = new Set([...grid.querySelectorAll('.theme-choice')].map(card => Math.round(card.getBoundingClientRect().top)));
    return {clientWidth:root.clientWidth,scrollWidth:root.scrollWidth,rows:rows.size};
  })()`);
  assert.equal(compact.scrollWidth, compact.clientWidth, "Compact theme picker must fit the viewport");
  assert.ok(compact.rows > 1, "Compact theme cards must wrap");
  await capture(sessionId, "appearance-settings-compact-keyboard");
  console.log("Theme picker native arrow/Home/End keys and 360px wrapping verified", compact);
  await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
}

async function checkHighContrast(sessionId, root, name, theme, scheme) {
  const read = () => run(sessionId, `(() => {
    const style = getComputedStyle(${root});
    return Object.fromEntries([
      'color-on-surface', 'color-outline', 'color-outline-variant', 'color-on-surface-variant', 'color-on-disabled',
      'glass-on-surface', 'glass-outline', 'glass-on-surface-variant',
    ].map(role => [role, style.getPropertyValue('--' + role).trim()]));
  })()`);
  const normal = await read();
  await media(sessionId, scheme, [{ name: "prefers-contrast", value: "more" }]);
  const high = await read();
  for (const role of ["color-outline", "color-outline-variant", "color-on-surface-variant", "color-on-disabled"]) {
    assert.equal(high[role], high["color-on-surface"], `${name} ${theme} ${scheme} ${role}`);
  }
  for (const role of ["glass-outline", "glass-on-surface-variant"]) {
    assert.equal(high[role], high["glass-on-surface"], `${name} ${theme} ${scheme} ${role}`);
  }
  await media(sessionId, scheme);
  assert.deepEqual(await read(), normal, `${name} ${theme} ${scheme} must restore normal contrast`);
  contrastChecks.push({ surface: name, theme, scheme });
}

async function checkPeachPlayback(sessionId, root, scheme, surface) {
  const selector = ".playback-button--primary:enabled";
  const computed = () => run(sessionId, `(() => {
    const root = ${root};
    const style = element => getComputedStyle(element);
    return {
      buttons: [...root.querySelectorAll(${JSON.stringify(selector)})].map(button => ({
        fill: style(button).backgroundColor, image: style(button).backgroundImage, ink: style(button).color,
      })),
      logos: [...root.querySelectorAll('.brand-logo')].map(logo => ({
        fill: style(logo.querySelector('path')).fill,
        stops: [...logo.querySelectorAll('stop')].map(stop => style(stop).stopColor),
      })),
    };
  })()`);
  const rgb = hex => `rgb(${hex.slice(1).match(/.{2}/g).map(channel => Number.parseInt(channel, 16)).join(", ")})`;
  const stops = ["#ff9a6b", "#f984b6", "#5a7bff"].map(rgb);
  const primary = rgb(expectedColors["peach-sky"][scheme][0]);
  await until(() => run(sessionId, `!!(${root}).querySelector(${JSON.stringify(selector)})`), `${surface} playback button`);
  const normal = await computed();
  for (const { fill, image, ink } of normal.buttons) {
    assert.equal(fill, primary, `${surface} primary fill under the gradient`);
    assert.deepEqual(image.match(/rgb\([^)]*\)/g), stops, `${surface} playback gradient`);
    assert.equal(ink, rgb("#141218"), `${surface} playback icon`);
  }
  for (const logo of normal.logos) assert.deepEqual(logo.stops, stops, `${surface} logo gradient`);
  for (const feature of [
    { name: "prefers-reduced-transparency", value: "reduce" },
    { name: "prefers-contrast", value: "more" },
    { name: "forced-colors", value: "active" },
  ]) {
    await media(sessionId, scheme, [feature]);
    const fallback = await computed();
    for (const { fill, image, ink } of fallback.buttons) {
      assert.equal(fill, primary, `${surface} ${feature.name} fallback fill`);
      assert.equal(image, "none", `${surface} ${feature.name} must remove the playback gradient`);
      assert.equal(ink, rgb("#141218"), `${surface} ${feature.name} playback icon`);
    }
    for (const logo of fallback.logos) assert.equal(logo.fill, primary, `${surface} ${feature.name} logo fill`);
  }
  await media(sessionId, scheme);
  assert.deepEqual(await computed(), normal, `${surface} gradient should return after restoring normal media`);
}

async function checkAccessibleMedia(page, scheme) {
  const { sessionId } = page;
  await media(sessionId, scheme, [{ name: "forced-colors", value: "active" }]);
  const forced = await run(sessionId, `(() => {
    const probe = document.createElement('span'); probe.style.color = 'CanvasText'; document.body.append(probe);
    const canvasText = getComputedStyle(probe).color; probe.remove();
    return {canvasText,fills:[...document.querySelectorAll('.brand-logo path')].map(path => getComputedStyle(path).fill)};
  })()`);
  assert.ok(forced.fills.length > 0 && forced.fills.every(fill => fill === forced.canvasText),
    "Forced colors must render every logo path in CanvasText");
  await capture(sessionId, "appearance-settings-miami-sunset-forced-colors");
  await media(sessionId, scheme, [{ name: "prefers-reduced-transparency", value: "reduce" }]);
  const backdrop = await run(sessionId,
    "[...document.querySelectorAll('.glass')].map(element => getComputedStyle(element).backdropFilter)");
  assert.ok(backdrop.every(filter => filter === "none"), "Reduced transparency must remove glass backdrop filters");
  console.log("New preset forced-colors logo and reduced-transparency verified", { forced, backdrop });
  await media(sessionId, scheme);
}

try {
  const { product } = await call("Browser.getVersion");
  const { id } = await call("Extensions.loadUnpacked", { path: extension });
  const origin = `chrome-extension://${id}`;
  const controller = await tab(`${origin}/dashboard.html`, "light", 1280);
  const seeded = await run(controller.sessionId, "chrome.runtime.sendMessage({target:'background',type:'consent-update',global:'off',autoImport:false,allSites:false})");
  assert.equal(seeded?.ok, true);
  const data = await run(controller.sessionId, "chrome.runtime.sendMessage({target:'background',type:'popup-state'})");
  assert.equal(data?.ok, true);
  const setSettings = settings => run(controller.sessionId, `chrome.storage.local.get('settings').then(({settings}) =>
    chrome.storage.local.set({settings:{...settings,...${JSON.stringify(settings)}}}))`);
  const overlayBundle = await readFile(join(extension, "overlay.js"), "utf8");
  console.log(`${product}; ${mode}; fixture network disabled by host resolver`);
  if (mode === "after") {
    await setSettings(themeSettings.standard);
    for (const scheme of ["light", "dark"]) await checkPopupZoom(origin, scheme);
  }

  for (const theme of mode === "before" ? ["standard", "neon"] : Object.keys(themeSettings)) {
    await setSettings(themeSettings[theme]);
    for (const scheme of ["light", "dark"]) {
      const playback = theme === "mint-night" || theme === "peach-sky" ? fixtureScript(data, false) : undefined;
      const dashboard = await tab(`${origin}/dashboard.html`, scheme, 1280, 900, playback);
      const panel = await tab(`${origin}/player.html`, scheme, 360, 900, playback);
      const mini = await overlay(overlayBundle, data, themeSettings[theme], scheme);
      const open = [["dashboard", dashboard, "document.documentElement"], ["panel", panel, "document.documentElement"],
        ["mini-player", mini, "fixtureRoot.querySelector('.theme-root')"]];
      const expectedTheme = theme === "custom" ? "custom" : theme;
      let expected;
      for (const [name, page, root] of open) {
        const palette = root;
        await until(async () => {
          const state = await appearance(page.sessionId, root, palette);
          return state.scheme === scheme && state.appearance === scheme && state.theme === expectedTheme;
        }, `${name} ${theme} ${scheme}`);
        const actual = await appearance(page.sessionId, root, palette);
        surfaces.push({ surface: name, theme, scheme, actual });
        if (expectedColors[theme] && (theme !== "standard" || mode === "after")) {
          assert.deepEqual([actual.primary.toLowerCase(), actual.background.toLowerCase()], expectedColors[theme][scheme],
            `${name} must retain the specified primary and background fills`);
        }
        if (expected) assert.deepEqual(actual, expected, `${name} palette differs from dashboard`);
        expected = actual;
        await call("Target.activateTarget", { targetId: page.targetId });
        if (name === "mini-player") await until(() => run(page.sessionId,
          "fixtureRoot.querySelector('.progress').getAttribute('aria-valuenow') === '64'"), "overlay playback position");
        if (name === "mini-player" && mode === "after" && theme !== "neon") {
          assert.equal(await run(page.sessionId,
            "getComputedStyle(fixtureRoot.querySelector('.rail')).outlineStyle"), "solid", "Quiet progress rail must retain a visible boundary");
        }
        if (theme === "peach-sky") await checkPeachPlayback(page.sessionId, root, scheme, name);
        await capture(page.sessionId, `${name}-${theme}-${scheme}`);
      }
      if (mode === "after") {
        await call("Target.activateTarget", { targetId: dashboard.targetId });
        await run(dashboard.sessionId, "location.hash = 'settings/appearance'");
        await until(() => run(dashboard.sessionId, "!!document.querySelector('.appearance-settings')?.getClientRects().length"), "appearance settings");
        await run(dashboard.sessionId, "document.querySelector('.appearance-settings').scrollIntoView({block:'start'})");
        if (theme === "custom") {
          await run(dashboard.sessionId, "[...document.querySelectorAll('.appearance-settings button')].find(button => button.textContent === '編集').click()");
          if (scheme === "dark") await run(dashboard.sessionId,
            "document.querySelector('[aria-label=\"プレビューの明るさ\"] button:last-child').click()");
        }
        const name = `appearance-settings-${theme}-${scheme}`;
        await capture(dashboard.sessionId, name);
        appearanceSwatches[name] = await run(dashboard.sessionId, `Array.from(
          document.querySelectorAll('.theme-choice:has(input[value="standard"]) .theme-swatch-colors > span'),
          swatch => {
            const { left, top, right, bottom } = swatch.getBoundingClientRect();
            return [Math.floor(left), Math.floor(top), Math.ceil(right), Math.ceil(bottom)];
          })`);
        if (theme === "miami-sunset" && scheme === "dark") {
          // Restore Standard before walking the presets through the real radio inputs.
          await setSettings(themeSettings.standard);
          await until(() => run(dashboard.sessionId,
            "document.querySelector('input[name=\"appearance-theme\"][value=\"standard\"]').checked"), "standard picker selection");
          await checkThemePicker(dashboard);
          await setSettings(themeSettings[theme]);
          await until(async () => (await appearance(dashboard.sessionId)).theme === theme, "restored picker theme");
          await checkAccessibleMedia(dashboard, scheme);
        }
      }
      const live = mode === "after" && theme === "standard" && scheme === "light";
      if (live) {
        for (const [name, page, root] of open) {
          const update = name === "mini-player"
            ? settings => run(page.sessionId, `fixtureSettings(${JSON.stringify(settings)})`) : setSettings;
          await call("Target.activateTarget", { targetId: page.targetId });
          await checkLiveAppearance(page.sessionId, root, update, name);
        }
      }
      await call("Target.activateTarget", { targetId: controller.targetId });
      const full = theme === "standard" || theme === "neon";
      const checkLive = live ? async popupSession => {
        await checkLiveAppearance(popupSession, "document.documentElement", setSettings, "popup");
        console.log("Live storage changes and system/explicit appearance verified in all four surfaces");
      } : undefined;
      const actual = await popup(origin, controller.sessionId, data, scheme, theme, "ja", full, checkLive);
      surfaces.push({ surface: "popup", theme, scheme, actual });
      assert.deepEqual(actual, expected, "Popup palette differs from dashboard");
      if (full) {
        await call("Target.activateTarget", { targetId: controller.targetId });
        assert.deepEqual(await popup(origin, controller.sessionId, data, scheme, theme, "en", true), expected);
      }
      for (const [name, page, root] of open) {
        if (mode === "after" && theme !== "custom" && (name === "dashboard" || name === "mini-player")) {
          await checkHighContrast(page.sessionId, root, name, theme, scheme);
        }
        await call("Target.closeTarget", { targetId: page.targetId });
      }
    }
  }
  await writeFile(join(output, "capture-manifest.json"),
    JSON.stringify({ mode, product, captures, surfaces, contrastChecks, appearanceSwatches, comparisons }, null, 2) + "\n");
  assert.ok(comparisons.every(result => result.dimensionsMatch && result.changedPixels === 0),
    "Standard/Neon screenshots changed. Inspect capture-manifest.json for pixel differences.");
  console.log(`Theme verification passed: ${captures.length} captures, ${surfaces.length} surface checks, ${contrastChecks.length} high contrast checks, ${comparisons.length} unchanged legacy images.`);
} finally {
  await call("Browser.close").catch(() => browser.kill());
  await exited.catch(() => {});
  const target = await realpath(profile);
  assert.ok(target === profile && dirname(target) === profileRoot && basename(target).startsWith("tc-jukebox-theme-"));
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
