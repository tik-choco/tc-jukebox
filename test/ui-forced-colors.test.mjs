import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { connect, evaluate } from "../scripts/ui-cdp.mjs";
import { volumeControlStyles } from "../src/shared/volume-control.ts";
import { fixedRem } from "../src/shared/fixed-rem.ts";

const chrome = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const shared = read("../src/shared/ui.css");
const brand = read("../src/shared/brand.css");
const mistai = read("../node_modules/@tik-choco/mistai/dist/preact/ui.css");
const overlay = fixedRem(read("../src/content/overlay.ts").match(/style\.replaceSync\(fixedRem\(`([\s\S]*?)`\)\);/)[1]
  .replace("${overlayThemeCss(uiCss)}",shared.replaceAll(":root, :host", ":where(.player, .close-menu, .snackbar, .playlist-picker)"))
  .replace("${brandCss}", brand)
  .replace("${volumeControlStyles}", volumeControlStyles));

it.skipIf(!existsSync(chrome))("uses system selection colors across screen styles and the overlay shadow root", async () => {
  const profileRoot = await realpath(tmpdir());
  const profile = await mkdtemp(join(profileRoot, "tc-jukebox-forced-colors-"));
  const browser = spawn(chrome, ["--headless", "--remote-debugging-pipe", `--user-data-dir=${profile}`,
    "--no-first-run", "--disable-background-networking", "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(browser, "exit");
  void exited.catch(() => {});
  const call = connect(browser);
  try {
    const { targetId } = await call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const run = expression => evaluate(call, sessionId, expression);
    for (const scheme of ["light", "dark"]) {
      await call("Emulation.setEmulatedMedia", { features: [
        { name: "forced-colors", value: "active" }, { name: "prefers-color-scheme", value: scheme },
      ] }, sessionId);
      expect(await run("matchMedia('(forced-colors: active)').matches")).toBe(true);
      for (const screen of ["dashboard", "popup", "panel", "overlay"]) {
        const css = screen === "overlay" ? overlay : shared + brand + (screen === "dashboard" ? mistai : "") + read(`../src/${screen}/style.css`).replace(/^@import "[^"]+";\r?\n/gm, "") + volumeControlStyles;
        const result = await run(`(() => {
        document.body.replaceChildren();
        const host = document.createElement('div');
        document.body.append(host);
        const root = ${screen === "overlay" ? "host.attachShadow({ mode: 'open' })" : "host"};
        const style = document.createElement('style');
        style.textContent = ${JSON.stringify(css)};
        root.append(style);
        const system = document.createElement('span');
        system.style.cssText = 'forced-color-adjust: none; background: Highlight; color: HighlightText; border: 1px solid Highlight';
        root.append(system);
        const expected = getComputedStyle(system);
        const fixtures = [
          ['filled', '', 'filled'], ['tonal', '', 'tonal'], ['selected', '', 'selected'],
          ['nav-item active', 'aria-current', 'page'], ['nav-item active', '', 'active'], ['', 'aria-current', 'true'],
          ['', 'aria-selected', 'true'], ['text', 'aria-pressed', 'true'],
          ['friend-select', 'aria-pressed', 'true'], ['', 'aria-pressed', 'true', 'segmented'],
          ['', 'aria-current', 'true', 'queue'], ['volume-mute', 'aria-pressed', 'true', 'volume-control'],
          ['filled playback-button playback-button--primary', 'aria-pressed', 'true', 'controls'],
          ['filled toggle', '', 'overlay controls', 'controls'], ['filled', '', 'overlay pill', 'pill'],
          ['heart', 'aria-pressed', 'true', 'page-row'],
        ];
        const failures = [];
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.classList.add('brand-logo');
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('fill', 'url(#gradient)');
        svg.append(path);
        root.append(svg);
        system.style.color = 'CanvasText';
        if (getComputedStyle(path).fill !== expected.color || getComputedStyle(svg).filter !== 'none') {
          failures.push(['brand logo', getComputedStyle(path).fill, expected.color]);
        }
        system.style.color = 'HighlightText';
        for (const [className, attribute, value, parentClass] of fixtures) {
          const parent = document.createElement('div');
          parent.className = parentClass ?? '';
          const button = document.createElement('button');
          button.className = className;
          if (attribute) button.setAttribute(attribute, value);
          parent.append(button);
          root.append(parent);
          const actual = getComputedStyle(button);
          for (const property of ['backgroundColor', 'color', 'borderTopColor']) {
            if (actual[property] !== expected[property]) failures.push([className, attribute, value, parentClass, property, actual[property], expected[property]]);
          }
        }
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.checked = true;
        root.append(toggle);
        for (const [pseudo, property] of [['::before', 'backgroundColor'], ['::after', 'color']]) {
          const actual = getComputedStyle(toggle, pseudo).backgroundColor;
          if (actual !== expected[property]) failures.push(['switch', pseudo, actual, expected[property]]);
        }
        if (${JSON.stringify(screen)} === 'dashboard') {
          const surface = document.createElement('section');
          surface.className = 'mistai-surface';
          const tabs = document.createElement('div');
          tabs.className = 'settings-tab-bar';
          const selected = document.createElement('button');
          selected.className = 'active'; selected.setAttribute('aria-selected', 'true');
          tabs.append(selected); surface.append(tabs); root.append(surface);
          const actual = getComputedStyle(selected);
          for (const property of ['backgroundColor', 'color', 'borderTopColor']) {
            if (actual[property] !== expected[property]) failures.push(['mistai selected tab', property, actual[property], expected[property]]);
          }
          const toggle = document.createElement('button');
          toggle.className = 'mistai-switch'; toggle.setAttribute('aria-checked', 'true');
          const thumb = document.createElement('span'); toggle.append(thumb); surface.append(toggle);
          if (getComputedStyle(toggle).backgroundColor !== expected.backgroundColor || getComputedStyle(thumb).backgroundColor !== expected.color) failures.push(['mistai switch']);
        }
        return failures;
        })()`);
        expect(result, `${screen} ${scheme}`).toEqual([]);
      }
    }

    await run(`(() => {
      document.body.replaceChildren();
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(shared)};
      const player = document.createElement('section');
      player.className = 'glass artwork-lit';
      const light = document.createElement('div');
      light.className = 'artwork-lighting';
      const image = document.createElement('img');
      image.className = 'artwork-lighting-image artwork-lighting-current';
      light.append(image);
      const play = document.createElement('button');
      play.id = 'playback-fixture';
      play.className = 'filled playback-button playback-button--primary';
      play.setAttribute('aria-pressed', 'true');
      const next = document.createElement('button');
      next.className = 'tonal playback-button';
      player.append(light, play, next);
      document.body.append(style, player);
    })()`);
    const media = features => call("Emulation.setEmulatedMedia", { features }, sessionId);
    const lightingDisplay = () => run("getComputedStyle(document.querySelector('.artwork-lighting')).display");
    await media([]);
    expect(await lightingDisplay()).toBe("block");
    for (const [name, value] of [["prefers-reduced-transparency", "reduce"], ["prefers-contrast", "more"], ["forced-colors", "active"]]) {
      await media([{ name, value }]);
      expect(await run(`matchMedia('(${name}: ${value})').matches`)).toBe(true);
      expect(await lightingDisplay()).toBe("none");
    }
    await media([{ name: "prefers-reduced-motion", value: "reduce" }]);
    expect(await lightingDisplay()).toBe("block");
    expect(await run("getComputedStyle(document.querySelector('.artwork-lighting-image')).transitionDuration")).toBe("0s");
    await media([]);
    expect(await run("getComputedStyle(document.querySelector('.artwork-lighting-image')).transitionDuration")).toBe("0.2s");

    await call("DOM.enable", {}, sessionId);
    await call("CSS.enable", {}, sessionId);
    const { root: { nodeId: documentId } } = await call("DOM.getDocument", {}, sessionId);
    const { nodeId } = await call("DOM.querySelector", { nodeId: documentId, selector: "#playback-fixture" }, sessionId);
    for (const [pseudo, opacity] of [["hover", "8%"], ["active", "12%"]]) {
      await call("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [pseudo] }, sessionId);
      expect(await run("getComputedStyle(document.querySelector('#playback-fixture')).getPropertyValue('--state-opacity')")).toBe(opacity);
    }
    for (const coarse of [false, true]) {
      await call("Emulation.setTouchEmulationEnabled", { enabled: coarse }, sessionId);
      const controls = await run(`Array.from(document.querySelectorAll('.playback-button'), button => {
        const { width, height } = button.getBoundingClientRect();
        return [width, height, getComputedStyle(button).borderTopLeftRadius];
      })`);
      const [[playWidth, playHeight, playRadius], [nextWidth, nextHeight]] = controls;
      expect(nextWidth, `coarse=${coarse}`).toBeGreaterThanOrEqual(coarse ? 48 : 28);
      expect(nextHeight).toBe(nextWidth);
      expect(playWidth).toBeGreaterThan(nextWidth);
      expect(playHeight).toBe(playWidth);
      expect(playRadius).toBe("50%");
    }
  } finally {
    await call("Browser.close").catch(() => browser.kill());
    await exited.catch(() => {});
    const target = await realpath(profile);
    expect(target).toBe(profile);
    expect(dirname(target)).toBe(profileRoot);
    expect(basename(target)).toMatch(/^tc-jukebox-forced-colors-/);
    await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
}, 30_000);
