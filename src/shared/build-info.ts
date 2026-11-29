import { PROTOCOL_VERSION } from "../core/constants";

declare const __BUILD_ID__: string;

/** Commit-derived build identifier injected by scripts/build.mjs; tests and unbundled code fall back to "dev". */
export const BUILD_ID: string = typeof __BUILD_ID__ === "string" && __BUILD_ID__ ? __BUILD_ID__ : "dev";

export const REPOSITORY_URL = "https://github.com/tik-choco/tc-jukebox";

export interface BuildInfo {
  extensionVersion: string;
  protocolVersion: number;
  buildId: string;
}

export function buildInfo(): BuildInfo {
  let extensionVersion = "";
  try { extensionVersion = chrome.runtime.getManifest().version; } catch { /* Not running as an extension page. */ }
  return { extensionVersion, protocolVersion: PROTOCOL_VERSION, buildId: BUILD_ID };
}
