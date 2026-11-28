export interface LyricLine { time: number; text: string }

export const MAX_LRC_TAGS_PER_LINE = 16;
export const MAX_LYRIC_LINES = 2_000;
export const MAX_LYRIC_CHARACTERS = 200_000;

function timedLine(line: string) {
  const tags = line.match(/^(?:\[\d{1,4}:[0-5]\d(?:\.\d{1,3})?\])+/)?.[0];
  if (!tags) return;
  const text = line.slice(tags.length).trim();
  if (/^\[\d+[:.]/.test(text)) return;
  return { tags, text };
}

export function validLrc(value: string): boolean {
  let found = false;
  for (const line of value.split(/\r?\n/)) {
    if (!line.trim() || /^\[(?:(?:ar|ti|al|by|re|ve):[^\]]*|offset:[+-]?\d{1,7})\]$/i.test(line)) continue;
    if (!timedLine(line)) return false;
    found = true;
  }
  return found;
}

/** Parse LRC timestamps without interpreting lyric text as markup. Offset is in milliseconds. */
export function parseLrc(value: string): LyricLine[] {
  if (value.length > 65_536) return [];
  const offsetTag = value.match(/^\[offset:([+-]?\d{1,7})\]\s*$/im);
  const offset = offsetTag ? Number(offsetTag[1]) / 1_000 : 0;
  const lines: LyricLine[] = [];
  let characters = 0;
  for (const raw of value.split(/\r?\n/)) {
    const line = timedLine(raw);
    if (!line) continue;
    let tags = 0;
    const times = new Set<number>();
    for (const match of line.tags.matchAll(/\[(\d{1,4}):(\d{2})(?:\.(\d{1,3}))?\]/g)) {
      if (++tags > MAX_LRC_TAGS_PER_LINE) return [];
      const time = Number(match[1]) * 60 + Number(match[2]) + Number(`0.${match[3] ?? "0"}`) + offset;
      const clampedTime = Math.max(0, time);
      if (times.has(clampedTime)) continue;
      times.add(clampedTime);
      // Empty lyrics render a one-character musical-note placeholder.
      characters += Math.max(1, line.text.length);
      if (lines.length >= MAX_LYRIC_LINES || characters > MAX_LYRIC_CHARACTERS) return [];
      lines.push({ time: clampedTime, text: line.text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

export function currentLyricIndex(lines: readonly LyricLine[], position: number): number {
  if (!Number.isFinite(position)) return -1;
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (lines[middle].time <= position) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
