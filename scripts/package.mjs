import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { listFiles, readReleaseVersion, zipPath } from "./release-config.mjs";

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ZIP32, UTF-8 names, raw DEFLATE, fixed 1980-01-01 timestamps and no extra fields.
export function createZip(entries) {
  const localRecords = [];
  const centralRecords = [];
  let offset = 0;
  const sorted = [...entries].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (sorted.length > 65535) throw new Error("ZIP32 のファイル数上限を超えています。");
  for (const { name, data } of sorted) {
    const filename = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(data, { level: 9 });
    if (filename.length > 65535 || data.length > 0xffffffff || compressed.length > 0xffffffff || offset > 0xffffffff) {
      throw new Error("ZIP32 のサイズ上限を超えています。");
    }
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    localRecords.push(local, filename, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    centralRecords.push(central, filename);
    offset += local.length + filename.length + compressed.length;
  }
  const central = Buffer.concat(centralRecords);
  if (offset + central.length > 0xffffffff) throw new Error("ZIP32 のサイズ上限を超えています。");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localRecords, central, end]);
}

export async function packageExtension({ root, build = () => execFileSync(process.execPath, [resolve(root, "scripts/build.mjs")], { cwd: root, stdio: "inherit" }) }) {
  const version = await readReleaseVersion(root);
  await build();
  const dist = resolve(root, "dist");
  const manifest = JSON.parse(await readFile(resolve(dist, "manifest.json"), "utf8"));
  if (manifest.version !== version || Object.hasOwn(manifest, "key")) {
    throw new Error("dist の manifest は同じ version の本番用である必要があります。");
  }
  const files = await listFiles(dist);
  const entries = await Promise.all(files.map(async (name) => ({ name, data: await readFile(resolve(dist, name)) })));
  const zip = createZip(entries);
  const hash = createHash("sha256").update(zip).digest("hex");
  const path = zipPath(root, version);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, zip);
  await writeFile(`${path}.sha256`, `${hash}  ${basename(path)}\n`);
  return { path, hash, size: zip.length, files };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await packageExtension({ root: fileURLToPath(new URL("../", import.meta.url)) });
    console.log(`作成しました: ${result.path} (${result.files.length} files, ${result.size} bytes)`);
    console.log(`SHA-256: ${result.hash}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
