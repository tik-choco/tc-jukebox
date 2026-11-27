import { mkdir, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";

const iconDir = new URL("../public/icons/", import.meta.url);
await mkdir(iconDir, { recursive: true });

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, checksum]);
}

function roundedBox(x, y, cx, cy, halfWidth, halfHeight, radius) {
  const dx = Math.max(0, Math.abs(x - cx) - halfWidth + radius);
  const dy = Math.max(0, Math.abs(y - cy) - halfHeight + radius);
  return dx * dx + dy * dy <= radius * radius;
}

function sample(x, y) {
  if (!roundedBox(x, y, 0.5, 0.5, 0.485, 0.485, 0.21)) return [0, 0, 0, 0];
  const heights = [0.11, 0.20, 0.29, 0.16, 0.10];
  if (heights.some((height, index) => roundedBox(x, y, 0.26 + 0.12 * index, 0.5, 0.038, height, 0.035))) {
    return [36, 27, 68, 255];
  }
  return [183 + 21 * (1 - y), 163 + 20 * (1 - y), 255, 255];
}

function icon(size) {
  const pixels = Buffer.alloc(size * (1 + 4 * size));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 4; i++) {
          const rgba = sample((x + (i + 0.5) / 4) / size, (y + (j + 0.5) / 4) / size);
          for (let c = 0; c < 4; c++) sum[c] += rgba[c];
        }
      }
      const offset = y * (1 + 4 * size) + 1 + x * 4;
      for (let c = 0; c < 3; c++) pixels[offset + c] = sum[3] ? Math.round(sum[c] * 255 / sum[3]) : 0;
      pixels[offset + 3] = Math.round(sum[3] / 16);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

await Promise.all([16, 48, 128].map((size) => writeFile(new URL(`icon${size}.png`, iconDir), icon(size))));
