import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

export function validateVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
      version.split(".").some((part) => Number(part) > 65535) || version === "0.0.0") {
    throw new Error("version は各桁 0〜65535 の x.y.z 形式で指定してください (0.0.0 を除く)。");
  }
  return version;
}

export async function readReleaseVersion(root) {
  const [pkg, lock, manifest] = await Promise.all(
    ["package.json", "package-lock.json", "public/manifest.json"].map(async (file) =>
      JSON.parse(await readFile(resolve(root, file), "utf8"))));
  const version = validateVersion(pkg.version);
  if (lock.version !== version || lock.packages?.[""]?.version !== version || manifest.version !== version) {
    throw new Error("package.json・package-lock.json・manifest.json の version が一致しません。");
  }
  return version;
}

export function zipPath(root, version) {
  return resolve(root, "release", `tc-jukebox-${validateVersion(version)}.zip`);
}

export async function listFiles(directory) {
  const files = [];
  async function visit(relative) {
    for (const entry of await readdir(resolve(directory, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.push(name);
      else throw new Error(`通常のファイルではありません: ${name}`);
    }
  }
  await visit("");
  return files.sort();
}
