import { MAX_AI_SONG_BYTES } from "./ai-songs";
import type { AiSongMime } from "./ai-songs";

export const MAX_AI_AUDIO_BYTES = MAX_AI_SONG_BYTES;
export type AudioMime = AiSongMime;
export interface AiAudio { bytes: Uint8Array; mime: AudioMime }

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function detectAudioMime(bytes: Uint8Array): AudioMime | undefined {
  const text = (offset: number, value: string) => bytes.length >= offset + value.length
    && [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  const mp3Frame = bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0
    && (bytes[1] & 0x18) !== 0x08 && (bytes[1] & 0x06) !== 0
    && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c;
  if (text(0, "ID3") || mp3Frame) return "audio/mpeg";
  if (text(0, "RIFF") && text(8, "WAVE")) return "audio/wav";
  if (text(0, "OggS")) return "audio/ogg";
  if (text(0, "fLaC")) return "audio/flac";
  if (bytes.length >= 12 && text(4, "ftyp")) return "audio/mp4";
}

export function validateAiAudio(bytes: Uint8Array): AudioMime {
  if (bytes.byteLength > MAX_AI_AUDIO_BYTES) throw new Error("音声は 32 MiB 以下にしてください。");
  const mime = detectAudioMime(bytes);
  if (!mime) throw new Error("対応していない音声形式です。MP3・WAV・OGG・FLAC・M4A を使用してください。");
  return mime;
}

/** Only keys and types are retained. Depth, breadth and output length are bounded. */
export function aiResponseStructure(value: unknown): string {
  let remaining = 80;
  const shape = (input: unknown, depth: number): unknown => {
    if (input === null) return "null";
    if (typeof input !== "object") return typeof input;
    if (depth >= 5 || --remaining <= 0) return Array.isArray(input) ? "array" : "object";
    if (Array.isArray(input)) return input.slice(0, 3).map(item => shape(item, depth + 1));
    return Object.fromEntries(Object.entries(input).slice(0, 15).map(([key, item]) => [key.slice(0, 80), shape(item, depth + 1)]));
  };
  return JSON.stringify(shape(value, 0));
}

export class AiSongResponseError extends Error {
  readonly structure: string;
  constructor(raw: unknown, message = "この AI の応答形式には対応していません") {
    super(message);
    this.name = "AiSongResponseError";
    this.structure = aiResponseStructure(raw);
  }
}

function decodeAudio(data: string): AiAudio {
  const base64 = data.replace(/[\r\n\t ]/g, "");
  if (base64.length > Math.ceil(MAX_AI_AUDIO_BYTES / 3) * 4) throw new Error("音声は 32 MiB 以下にしてください。");
  if (!base64 || base64.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error("音声の base64 データが壊れています。");
  let decoded: string;
  try { decoded = atob(base64); } catch { throw new Error("音声の base64 データが壊れています。"); }
  if (decoded.length > MAX_AI_AUDIO_BYTES) throw new Error("音声は 32 MiB 以下にしてください。");
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
  return { bytes, mime: validateAiAudio(bytes) };
}

export function parseAiSongResponse(raw: unknown): AiAudio {
  const choices = object(raw)?.choices;
  const message = object(Array.isArray(choices) ? object(choices[0])?.message : undefined);
  const audio = object(message?.audio);
  const candidates = typeof audio?.data === "string" ? [audio.data] : [];
  const content = message?.content;
  if (Array.isArray(content)) {
    for (const value of content) {
      const item = object(value);
      if (!item || !["audio", "output_audio", "input_audio"].includes(String(item.type))) continue;
      const nested = object(item[String(item.type)]) ?? object(item.audio);
      const data = nested?.data ?? item.data;
      if (typeof data === "string") candidates.push(data);
    }
  }
  if (typeof content === "string") {
    const match = /data:audio\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\r\n]+)/i.exec(content);
    if (match) candidates.push(match[1]);
  }
  const isUrl = (value: string) => /^\s*https:\/\//i.test(value);
  let invalid: unknown;
  for (const data of candidates) {
    if (isUrl(data)) continue;
    try { return decodeAudio(data); } catch (error) { invalid ??= error; }
  }
  if (invalid) throw invalid;
  const urlOnly = candidates.some(isUrl) || typeof content === "string" && /https:\/\//i.test(content)
    || typeof audio?.url === "string"
    || Array.isArray(content) && content.some(item => {
      const entry = object(item);
      return typeof entry?.url === "string" || [entry?.audio, entry?.output_audio, entry?.input_audio]
        .some(audio => typeof object(audio)?.url === "string");
    });
  throw new AiSongResponseError(raw, urlOnly
    ? "音声の URL だけを返す AI には対応していません。音声データを直接返すモデルを選んでください。"
    : undefined);
}

export function musicModels(models: string[]): string[] {
  return [...new Set(models.filter(model => typeof model === "string" && model.length <= 200 && /lyria|music|song/i.test(model)))];
}
