import { AppError } from "../shared/app-error";
import { AiSongResponseError, MAX_AI_AUDIO_BYTES } from "../shared/ai-song-response";

const MAX_BASE64_CHARS = Math.ceil(MAX_AI_AUDIO_BYTES / 3) * 4;
const MAX_STREAM_BYTES = MAX_BASE64_CHARS + 4 * 1024 * 1024;
const MAX_EVENT_CHARS = MAX_BASE64_CHARS + 65_536;

/** OpenRouter deltas are slices of one base64 string, including incomplete quartets. */
export async function readCompositionSse(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new Error();
  if (Number(response.headers.get("content-length")) > MAX_STREAM_BYTES) throw new Error();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const audio: string[] = [];
  let last: unknown;
  const fragments: string[] = [];
  let lineChars = 0;
  let wireBytes = 0;
  let audioChars = 0;
  let done = false;
  let events = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });

  function line(value: string): void {
    if (!value.startsWith("data:")) return;
    const data = value.slice(5).trim();
    if (!data) return;
    if (++events > 65_536) throw new Error();
    if (data === "[DONE]") { done = true; return; }
    const raw = JSON.parse(data) as { error?: unknown; choices?: { delta?: { audio?: { data?: unknown } } }[] };
    last = raw;
    if (raw?.error) throw new Error();
    const fragment = raw?.choices?.[0]?.delta?.audio?.data;
    if (fragment === undefined) return;
    if (typeof fragment !== "string" || !/^[A-Za-z0-9+/=]*$/.test(fragment)) throw new Error();
    audioChars += fragment.length;
    if (audioChars > MAX_BASE64_CHARS) throw new AppError("errAiAudioTooLarge");
    audio.push(fragment);
  }

  function consume(chunk: string): void {
    let start = 0;
    while (!done && start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      const part = chunk.slice(start, newline < 0 ? undefined : newline);
      lineChars += part.length;
      if (lineChars > MAX_EVENT_CHARS) throw new Error();
      fragments.push(part);
      if (newline < 0) return;
      line(fragments.join("").replace(/\r$/, ""));
      fragments.length = 0;
      lineChars = 0;
      start = newline + 1;
    }
  }

  try {
    signal.throwIfAborted();
    while (!done) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      wireBytes += chunk.value.byteLength;
      if (wireBytes > MAX_STREAM_BYTES) throw new Error();
      consume(decoder.decode(chunk.value, { stream: true }));
    }
    if (!done) {
      consume(decoder.decode());
      if (!done) line(fragments.join("").replace(/\r$/, ""));
    }
    signal.throwIfAborted();
    if (!done) throw new AppError("errAiAudioStreamTruncated");
    if (!audioChars) throw new AiSongResponseError(last);
    return { choices: [{ message: { audio: { data: audio.join("") } } }] };
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
