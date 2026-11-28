import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readReleaseVersion, validateVersion } from "./release-config.mjs";

// Locate a JSON property without rewriting whitespace, ordering or unrelated values.
function replaceVersion(text, path, version) {
  const tokens = [...text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g)];
  let cursor = 0;
  let target;
  function value(currentPath) {
    const token = tokens[cursor++];
    if (JSON.stringify(currentPath) === JSON.stringify(path)) target = token;
    if (token[0] === "{") {
      while (tokens[cursor][0] !== "}") {
        const key = JSON.parse(tokens[cursor++][0]);
        cursor++; // colon
        value([...currentPath, key]);
        if (tokens[cursor][0] === ",") cursor++;
      }
      cursor++;
    } else if (token[0] === "[") {
      let index = 0;
      while (tokens[cursor][0] !== "]") {
        value([...currentPath, index++]);
        if (tokens[cursor][0] === ",") cursor++;
      }
      cursor++;
    }
  }
  value([]);
  if (!target) throw new Error(`version の更新箇所が見つかりません: ${path.join(".")}`);
  return text.slice(0, target.index) + JSON.stringify(version) + text.slice(target.index + target[0].length);
}

export async function updateVersion(root, bump) {
  const previous = await readReleaseVersion(root);
  const parts = previous.split(".").map(Number);
  const index = ["major", "minor", "patch"].indexOf(bump);
  if (index >= 0) {
    parts[index] += 1;
    parts.fill(0, index + 1);
  }
  const next = validateVersion(index >= 0 ? parts.join(".") : bump ?? "");
  const paths = ["package.json", "package-lock.json", "public/manifest.json"];
  const originals = await Promise.all(paths.map((file) => readFile(resolve(root, file), "utf8")));
  const updated = originals.map((text, index) => {
    const result = replaceVersion(text, ["version"], next);
    return index === 1 ? replaceVersion(result, ["packages", "", "version"], next) : result;
  });
  let written = 0;
  try {
    for (let i = 0; i < paths.length; i++) {
      await writeFile(resolve(root, paths[i]), updated[i]);
      written++;
    }
    await readReleaseVersion(root);
  } catch (error) {
    await Promise.all(paths.slice(0, written).map((file, i) => writeFile(resolve(root, file), originals[i])));
    throw error;
  }
  return { previous, version: next };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error("使い方: node scripts/version.mjs <patch|minor|major|x.y.z>");
    const result = await updateVersion(fileURLToPath(new URL("../", import.meta.url)), process.argv[2]);
    console.log(`version を更新しました: ${result.previous} -> ${result.version}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
