import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { updateVersion } from "../scripts/version.mjs";
import { packageExtension } from "../scripts/package.mjs";
import { listFiles, readReleaseVersion } from "../scripts/release-config.mjs";

const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "tc-jukebox-release-"));
  roots.push(root);
  await mkdir(resolve(root, "public"));
  await writeFile(resolve(root, "package.json"), JSON.stringify({ version: "1.2.3", scripts: { keep: "value" } }));
  await writeFile(resolve(root, "package-lock.json"), JSON.stringify({ version: "1.2.3", packages: { "": { name: "tc-jukebox", version: "1.2.3" }, dependency: { version: "9.8.7" } } }));
  await writeFile(resolve(root, "public/manifest.json"), '{\n  "version": "1.2.3",\n  "permissions": ["storage"]\n}\n');
  return root;
}

describe("release version", () => {
  it.each([["patch", "1.2.4"], ["minor", "1.3.0"], ["major", "2.0.0"], ["2.3.4", "2.3.4"]])("updates all versions with %s", async (bump, next) => {
    const root = await fixture();
    const manifest = await readFile(resolve(root, "public/manifest.json"), "utf8");
    await expect(updateVersion(root, bump)).resolves.toEqual({ previous: "1.2.3", version: next });
    expect(await readReleaseVersion(root)).toBe(next);
    const lock = JSON.parse(await readFile(resolve(root, "package-lock.json"), "utf8"));
    expect(lock.packages.dependency.version).toBe("9.8.7");
    expect(await readFile(resolve(root, "public/manifest.json"), "utf8")).toBe(manifest.replace("1.2.3", next));
  });

  it.each(["package.json", "package-lock.json", "public/manifest.json"])("rejects mismatch in %s before writing", async (file) => {
    const root = await fixture();
    const path = resolve(root, file);
    await writeFile(path, (await readFile(path, "utf8")).replace("1.2.3", "1.2.2"));
    const before = await Promise.all(["package.json", "package-lock.json", "public/manifest.json"].map((name) => readFile(resolve(root, name), "utf8")));
    await expect(updateVersion(root, "patch")).rejects.toThrow("一致しません");
    expect(await Promise.all(["package.json", "package-lock.json", "public/manifest.json"].map((name) => readFile(resolve(root, name), "utf8")))).toEqual(before);
  });

  it("rejects lock root package mismatch", async () => {
    const root = await fixture();
    const path = resolve(root, "package-lock.json");
    const lock = JSON.parse(await readFile(path, "utf8"));
    lock.packages[""].version = "1.0.0";
    await writeFile(path, JSON.stringify(lock));
    await expect(updateVersion(root, "patch")).rejects.toThrow("一致しません");
  });

  it("updates version paths regardless of ordering and nested version properties", async () => {
    const root = await fixture();
    await writeFile(resolve(root, "package.json"), '{ "metadata": { "version": "keep" }, "version": "1.2.3" }\n');
    await writeFile(resolve(root, "package-lock.json"), '{ "packages": { "dependency": { "version": "keep" }, "": { "dependencies": {}, "version": "1.2.3" } }, "version": "1.2.3" }\n');
    await writeFile(resolve(root, "public/manifest.json"), '{ "nested": [{ "version": "keep", "text": "escaped \\\"version\\\"" }], "version": "1.2.3" }\n');
    await updateVersion(root, "patch");
    expect(await readReleaseVersion(root)).toBe("1.2.4");
    for (const file of ["package.json", "package-lock.json", "public/manifest.json"]) {
      expect(await readFile(resolve(root, file), "utf8")).toContain('"version": "keep"');
    }
  });

  it.each(["0.0.0", "1.2", "01.2.3", "1.2.3-beta", "65536.0.0", "bogus"])("rejects invalid target %s", async (bump) => {
    const root = await fixture();
    await expect(updateVersion(root, bump)).rejects.toThrow("x.y.z");
    expect(await readReleaseVersion(root)).toBe("1.2.3");
  });
});

describe("release ZIP", () => {
  it("builds first and produces identical archives with exactly the dist content", async () => {
    const root = await fixture();
    let builds = 0;
    const build = async () => {
      builds++;
      await mkdir(resolve(root, "dist/icons"), { recursive: true });
      await writeFile(resolve(root, "dist/manifest.json"), await readFile(resolve(root, "public/manifest.json")));
      await writeFile(resolve(root, "dist/z.js"), "console.log('bundled');\n");
      await writeFile(resolve(root, "dist/icons/日本語.bin"), Buffer.from([0, 255, 14, 3]));
    };
    const first = await packageExtension({ root, build });
    const before = await readFile(first.path);
    await utimes(resolve(root, "dist/z.js"), new Date(0), new Date(0));
    const second = await packageExtension({ root, build });
    const zip = await readFile(second.path);
    expect(builds).toBe(2);
    expect(zip).toEqual(before);
    expect(first.hash).toBe(second.hash);
    expect(first.hash).toBe(createHash("sha256").update(zip).digest("hex"));
    expect(await readFile(`${first.path}.sha256`, "utf8")).toBe(`${first.hash}  tc-jukebox-1.2.3.zip\n`);

    const extracted = new Map();
    let offset = 0;
    while (zip.readUInt32LE(offset) === 0x04034b50) {
      expect(zip.readUInt16LE(offset + 10)).toBe(0);
      expect(zip.readUInt16LE(offset + 12)).toBe(33);
      const compressedSize = zip.readUInt32LE(offset + 18);
      const filenameSize = zip.readUInt16LE(offset + 26);
      const extraSize = zip.readUInt16LE(offset + 28);
      const name = zip.subarray(offset + 30, offset + 30 + filenameSize).toString("utf8");
      const start = offset + 30 + filenameSize + extraSize;
      extracted.set(name, inflateRawSync(zip.subarray(start, start + compressedSize)));
      offset = start + compressedSize;
    }
    expect(zip.readUInt32LE(offset)).toBe(0x02014b50);
    expect([...extracted.keys()]).toEqual(await listFiles(resolve(root, "dist")));
    for (const [name, content] of extracted) expect(content).toEqual(await readFile(resolve(root, "dist", name)));
  });

  it("rejects a development manifest", async () => {
    const root = await fixture();
    const build = async () => {
      await mkdir(resolve(root, "dist"));
      await writeFile(resolve(root, "dist/manifest.json"), JSON.stringify({ version: "1.2.3", key: "dummy-key" }));
    };
    await expect(packageExtension({ root, build })).rejects.toThrow("本番用");
  });
});
