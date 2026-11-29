import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

/**
 * SHA-256 of the exact mistai 0.10.5 files this adapter replaces. Any other content (a new mistai release,
 * a patched install) stops the build, so a new storage or network path cannot slip through unreviewed.
 * Remove this adapter once mistai exposes injection points (tik-choco-lab/mistai#1, tik-choco/tc-jukebox#22).
 */
const REVIEWED_SOURCES = {
  "model-catalog.js": "3aaa1ff5e341312958b0ba9a566fb4b4ff25f0059e241d48fc1a78689c1ecf9b",
  "preact/hooks.js": "5f83383fd6fea9de43cf23ca76f95379248e09bbe87b0694ce7c1ddd1b02c112",
  "preact/settings.js": "706e6d6d23ea6e0a30fe27f5bdcb7e1ab79ce0a0ca824f55eddd6f79568deeff",
  "preact/SharingPanel.js": "5299e9e0022a15a228aaf91e37623267444f681f972224a6046f6cdaefe009ed",
};

/** mistai 0.10.5 owns automatic discovery and localStorage. Extension discovery
 * must instead pass through background permission, consent and diagnostics. */
export function adaptMistaiSettings(source, filename) {
  const path = filename.replaceAll("\\", "/").split("?")[0];
  if (!path.includes("/@tik-choco/mistai/dist/")) return;
  const file = path.slice(path.indexOf("/@tik-choco/mistai/dist/") + "/@tik-choco/mistai/dist/".length);
  const expected = REVIEWED_SOURCES[file];
  if (!expected) return;
  const actual = createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex");
  if (actual !== expected) {
    throw new Error(`mistai settings adapter: ${file} differs from the reviewed mistai 0.10.5 source; review the adapter before building`);
  }
  if (path.endsWith("/model-catalog.js")) return `
export function modelFetchStatus() { return undefined; }
export function subscribeModelFetchStatus() { return () => {}; }
export function cacheRoomModels() {}
export async function refreshProviderModels() {}
export async function revalidateProviderModels() {}
`;
  if (path.endsWith("/preact/hooks.js")) {
    const start = source.indexOf("export function useLlmConfig() {");
    const end = source.indexOf("export function useModelFetchStatus()", start);
    if (start < 0 || end < 0) throw new Error("mistai settings adapter requires review after a library change");
    return source.slice(0, start) + `export function useLlmConfig() {
  const [config, setConfig] = useState(emptyLlmConfig);
  return { config, save(mutate) { const next = structuredClone(config); mutate(next); setConfig(next); } };
}
` + source.slice(end);
  }
  if (path.endsWith("/preact/settings.js")) {
    const original = "import { fetchVoices } from '../openai.js';";
    if (!source.includes(original)) throw new Error("mistai voice discovery adapter requires review");
    return source.replace(original, "const fetchVoices = async () => [];");
  }
  if (path.endsWith("/preact/SharingPanel.js")) return `
import { h } from 'preact';
export function SharingPanel() {
  return h('div', { class: 'sharing-panel', role: 'tabpanel' },
    h('p', { class: 'hint' }, 'モデル提供は未対応です。受信要求の費用上限・レート制限・停止処理を備えてから対応します。'),
    h('p', { class: 'hint' }, 'この拡張機能からモデルを提供する通信は開始されません。'));
}
`;
}

export const mistaiSettingsBuildPlugin = {
  name: "mistai-extension-settings",
  setup(plugin) {
    plugin.onLoad({ filter: /[\\/]@tik-choco[\\/]mistai[\\/]dist[\\/](?:model-catalog|preact[\\/](?:hooks|settings|SharingPanel))\.js$/ }, async ({ path }) => ({
      contents: adaptMistaiSettings(await readFile(path, "utf8"), path), loader: "js",
    }));
  },
};

export const mistaiSettingsTestPlugin = {
  name: "mistai-extension-settings",
  enforce: "pre",
  transform(source, id) { return adaptMistaiSettings(source, id); },
};
