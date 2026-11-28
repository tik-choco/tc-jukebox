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
const overlay = fixedRem(read("../src/content/overlay.ts").match(/style\.replaceSync\(fixedRem\(`([\s\S]*?)`\)\);/)[1]
  .replace(/\$\{uiCss[^\n]+/, shared.replaceAll(":root, :host", ":where(.player, .close-menu, .snackbar, .playlist-picker)"))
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
        const css = screen === "overlay" ? overlay : shared + brand + read(`../src/${screen}/style.css`).replace(/^@import "[^"]+";\r?\n/gm, "") + volumeControlStyles;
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
        return failures;
        })()`);
        expect(result, `${screen} ${scheme}`).toEqual([]);
      }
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
