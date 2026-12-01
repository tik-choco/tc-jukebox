import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { connect, evaluate, until } from "./ui-cdp.mjs";

const [chromePath, extensionPath = "dist"] = process.argv.slice(2);
assert.ok(chromePath, "Usage: node scripts/ui-settings-tabs-screenshots.mjs <chrome.exe> [dist]");
const chrome = await realpath(chromePath);
const extension = await realpath(extensionPath);
const output = resolve("ui-screenshots", "settings-tabs");
await mkdir(output, { recursive: true });
const profileRoot = await realpath(tmpdir());
const profile = await mkdtemp(join(profileRoot, "tc-jukebox-settings-tabs-"));
const browser = spawn(chrome, ["--headless", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  "--host-resolver-rules=MAP * ~NOTFOUND", "about:blank"],
{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
const exited = once(browser, "exit");
void exited.catch(() => {});
const call = connect(browser);
const run = (sessionId, expression) => evaluate(call, sessionId, expression);
const tablist = '[role="tablist"][aria-label="設定"]';
const tabs = [["general", "一般"], ["appearance", "外観"], ["privacy", "プライバシー"],
  ["integrations", "連携"], ["ai", "AI"], ["backup", "バックアップ"], ["advanced", "詳細"]];
const themes = ["standard", "neon", "miami-neon-86", "new-york-concrete", "los-angeles-92",
  "san-francisco-fog", "las-vegas-jackpot", "los-angeles-money", "miami-sunset", "mint-night", "peach-sky"];
const captures = [];
const checks = [];

async function media(sessionId, scheme, extra = []) {
  await call("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }, ...extra,
  ] }, sessionId);
}

async function size(sessionId, width) {
  await call("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
}

async function select(sessionId, id, label) {
  await run(sessionId, `location.hash = ${JSON.stringify(`settings/${id}`)}`);
  await until(() => run(sessionId, `document.querySelector(${JSON.stringify(tablist)} + ' [aria-selected="true"]')?.textContent === ${JSON.stringify(label)}`), `${label} selected`);
  await run(sessionId, "document.activeElement?.blur(); window.scrollTo(0, 0); document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
}

async function capture(sessionId, name, fullPage = true) {
  const { cssContentSize } = await call("Page.getLayoutMetrics", {}, sessionId);
  const { data } = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage,
    ...(fullPage ? { clip: { x: 0, y: 0, width: Math.ceil(cssContentSize.width), height: Math.ceil(cssContentSize.height), scale: 1 } } : {}),
  }, sessionId);
  const path = join(output, `${name}.png`);
  await writeFile(path, Buffer.from(data, "base64"));
  captures.push(path);
  console.log(path);
}

async function verifyTabs(sessionId, theme, scheme, mode) {
  await run(sessionId, "document.activeElement?.blur(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const actual = await run(sessionId, `(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    const rgba = color => {
      context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].map((value, index) => index === 3 ? value / 255 : value);
    };
    const composite = (foreground, background) => foreground.slice(0, 3).map((value, index) => value * foreground[3] + background[index] * (1 - foreground[3]));
    const luminance = rgb => rgb.map(value => {
      const channel = value / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    const contrast = (first, second) => (Math.max(luminance(first), luminance(second)) + .05) / (Math.min(luminance(first), luminance(second)) + .05);
    const list = document.querySelector(${JSON.stringify(tablist)});
    const buttons = [...list.querySelectorAll('[role="tab"]')];
    return buttons.map(button => {
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      const style = getComputedStyle(button);
      const ancestors = []; for (let node = button; node; node = node.parentElement) ancestors.unshift(node);
      const background = ancestors.reduce((color, node) => composite(rgba(getComputedStyle(node).backgroundColor), color), [255, 255, 255]);
      const textContrast = contrast(composite(rgba(style.color), background), background);
      const indicatorContrast = contrast(composite(rgba(style.borderBottomColor), background), background);
      return { label: button.textContent, selected: button.getAttribute('aria-selected'), tabIndex: button.tabIndex,
        panel: panel?.getAttribute('role'), labelledBy: panel?.getAttribute('aria-labelledby') === button.id,
        visible: !!button.getClientRects().length, color: style.color, background, textContrast, indicatorContrast,
        indicatorWidth: parseFloat(style.borderBottomWidth) };
    });
  })()`);
  assert.deepEqual(actual.map(tab => tab.label), tabs.map(([, label]) => label));
  assert.equal(actual.filter(tab => tab.selected === "true").length, 1);
  assert.equal(actual.filter(tab => tab.tabIndex === 0).length, 1);
  assert.ok(actual.every(tab => tab.panel === "tabpanel" && tab.labelledBy && tab.visible));
  assert.ok(actual.every(tab => tab.textContrast >= 4.5), `${theme} ${scheme} ${mode} label contrast: ${JSON.stringify(actual)}`);
  const selected = actual.find(tab => tab.selected === "true");
  assert.ok(selected.indicatorWidth >= 3 && selected.indicatorContrast >= 3,
    `${theme} ${scheme} ${mode} selected indicator contrast: ${JSON.stringify(selected)}`);
  checks.push({ theme, scheme, mode, tabs: actual });
}

async function key(sessionId, name, code) {
  await call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: name, code: name, windowsVirtualKeyCode: code }, sessionId);
  await call("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code }, sessionId);
}

try {
  const { product } = await call("Browser.getVersion");
  const { id } = await call("Extensions.loadUnpacked", { path: extension });
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  await call("Page.enable", {}, sessionId);
  await size(sessionId, 1280);
  await media(sessionId, "light");
  await call("Page.navigate", { url: `chrome-extension://${id}/dashboard.html` }, sessionId);
  await until(() => run(sessionId, "document.readyState === 'complete' && !!document.querySelector('#app')?.children.length"), "dashboard");
  const consent = await run(sessionId, "chrome.runtime.sendMessage({target:'background',type:'consent-update',global:'off',autoImport:false,allSites:false})");
  assert.equal(consent?.ok, true);
  const settings = value => run(sessionId, `chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({settings:{...settings,...${JSON.stringify(value)}}}))`);
  await settings({ theme: "standard", appearance: "system" });
  for (const scheme of ["light", "dark"]) {
    await media(sessionId, scheme);
    await size(sessionId, 1280);
    for (const [id, label] of tabs) {
      await select(sessionId, id, label);
      assert.equal(await run(sessionId, "getComputedStyle(document.documentElement).colorScheme"), scheme);
      await capture(sessionId, `${id}-${scheme}`);
    }
    await select(sessionId, "general", "一般");
    await size(sessionId, 360);
    await run(sessionId, `document.querySelector(${JSON.stringify(tablist)} + ' [aria-selected="true"]').focus()`);
    for (const [name, code, label] of [["End", 35, "詳細"], ["ArrowRight", 39, "一般"],
      ["ArrowLeft", 37, "詳細"], ["Home", 36, "一般"]]) {
      await key(sessionId, name, code);
      await until(() => run(sessionId, `document.activeElement?.textContent === ${JSON.stringify(label)} && document.activeElement?.getAttribute('aria-selected') === 'true'`), `360px ${name} focus`);
      await run(sessionId, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      const focused = await run(sessionId, `(() => {
        const rect = document.activeElement.getBoundingClientRect();
        return { left: rect.left, right: rect.right, viewport: document.documentElement.clientWidth };
      })()`);
      assert.ok(focused.left >= 0 && focused.right <= focused.viewport + 1, `${name} tab must scroll into view`);
    }
    await run(sessionId, "window.scrollTo(0, 0)");
    const compact = await run(sessionId, `(() => {
      const list = document.querySelector(${JSON.stringify(tablist)}), root = document.documentElement;
      const rect = list.getBoundingClientRect();
      return { viewport: root.clientWidth, page: root.scrollWidth, left: rect.left, right: rect.right,
        tabWidth: list.scrollWidth, visibleWidth: list.clientWidth, overflow: getComputedStyle(list).overflowX };
    })()`);
    assert.ok(compact.page <= compact.viewport, `360px page overflow: ${JSON.stringify(compact)}`);
    assert.ok(compact.left >= 0 && compact.right <= 361, "Tab bar must fit the viewport");
    assert.ok(compact.tabWidth <= compact.visibleWidth || ["auto", "scroll"].includes(compact.overflow), "Tabs must wrap or scroll");
    checks.push({ scheme, compact });
    await capture(sessionId, `tabbar-360-${scheme}`, false);
    await size(sessionId, 1280);
  }
  for (const theme of themes) {
    await settings({ theme, appearance: "system" });
    await until(() => run(sessionId, `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`), theme);
    for (const scheme of ["light", "dark"]) {
      await media(sessionId, scheme);
      await verifyTabs(sessionId, theme, scheme, "normal");
      await media(sessionId, scheme, [{ name: "prefers-contrast", value: "more" }]);
      await verifyTabs(sessionId, theme, scheme, "prefers-contrast");
      await media(sessionId, scheme, [{ name: "forced-colors", value: "active" }]);
      await verifyTabs(sessionId, theme, scheme, "forced-colors");
    }
  }
  await writeFile(join(output, "capture-manifest.json"), JSON.stringify({ product, captures, checks }, null, 2) + "\n");
  console.log(`Saved ${captures.length} screenshots; verified tab semantics across ${themes.length} themes, both schemes and contrast modes.`);
} finally {
  await call("Browser.close").catch(() => browser.kill());
  await exited.catch(() => {});
  const target = await realpath(profile);
  assert.ok(target === profile && dirname(target) === profileRoot && basename(target).startsWith("tc-jukebox-settings-tabs-"));
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
