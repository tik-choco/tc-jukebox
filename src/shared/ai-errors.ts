import { MESSAGES_JA, MistaiError, type MistaiErrorCode } from "@tik-choco/mistai";
import { localizedMessage, type MessageKey } from "./localized-message";

export const MISTL_ORIGIN_HELP_HREF = "#settings/ai/mistl-origin";
export const MISTL_ORIGIN_NOT_ALLOWED = "MISTL_ORIGIN_NOT_ALLOWED";

export class MistlOriginNotAllowedError extends Error {
  readonly code: typeof MISTL_ORIGIN_NOT_ALLOWED = MISTL_ORIGIN_NOT_ALLOWED;

  constructor() {
    super("");
    this.name = "MistlOriginNotAllowedError";
  }
}

export class AiConsentRequiredError extends Error {
  readonly code = "AI_CONSENT_REQUIRED" as const;

  constructor() {
    super("AI_CONSENT_REQUIRED");
    this.name = "AiConsentRequiredError";
  }
}

export type AiErrorCode = MistaiErrorCode | MistlOriginNotAllowedError["code"] | AiConsentRequiredError["code"];
export type AiRpcFailure = {
  ok: false;
  code?: AiErrorCode;
  errorCode?: MessageKey;
  errorParams?: (string | number)[];
  errorDetailCode?: MessageKey;
  error: string;
};

export function extensionOrigin(): string {
  const origin = typeof location === "undefined" ? "" : location.origin;
  if (/^(chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[0-9a-f-]{36})$/.test(origin)) return origin;
  return typeof chrome !== "undefined" && /^[a-p]{32}$/.test(chrome.runtime?.id ?? "")
    ? `chrome-extension://${chrome.runtime.id}` : localizedMessage("aiErrorExtensionOrigin");
}

export function isLocalMistlUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch { return false; }
}

const originDenials = new WeakMap<Response, Promise<boolean>>();

/** Compare only mistl's guard response. Body text never crosses the HTTP boundary. */
export function isMistlOriginDenied(response: Response, url: string, signal?: AbortSignal): Promise<boolean> {
  if (response.status !== 403 || !isLocalMistlUrl(url)) return Promise.resolve(false);
  let result = originDenials.get(response);
  if (!result) {
    result = readMistlOriginDenied(response, signal);
    originDenials.set(response, result);
  }
  return result;
}

async function readMistlOriginDenied(response: Response, signal?: AbortSignal): Promise<boolean> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let text = "";
  let bytes = 0;
  const decoder = new TextDecoder();
  try {
    if (Number(response.headers.get("content-length")) > 1_024) return false;
    reader = response.clone().body?.getReader();
    if (!reader) return false;
    while (true) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 1_024) return false;
      text += decoder.decode(chunk.value, { stream: true });
    }
    const raw = JSON.parse(text + decoder.decode()) as { error?: unknown } | null;
    if (!raw || typeof raw !== "object" || !raw.error || typeof raw.error !== "object" || Array.isArray(raw.error)) return false;
    const error = raw.error as Record<string, unknown>;
    return error.message === "origin not allowed" && !Object.hasOwn(error, "code") && !Object.hasOwn(error, "type");
  } catch { return false; }
  finally {
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

export function isAiErrorCode(code: unknown): code is AiErrorCode {
  return code === "AI_CONSENT_REQUIRED" || code === MISTL_ORIGIN_NOT_ALLOWED
    || (typeof code === "string" && Object.hasOwn(MESSAGES_JA.errors, code));
}

export function aiErrorFromCode(code: unknown): MistaiError | MistlOriginNotAllowedError | AiConsentRequiredError | undefined {
  if (code === "AI_CONSENT_REQUIRED") return new AiConsentRequiredError();
  if (code === MISTL_ORIGIN_NOT_ALLOWED) return new MistlOriginNotAllowedError();
  if (typeof code === "string" && Object.hasOwn(MESSAGES_JA.errors, code)) {
    return new MistaiError(code as MistaiErrorCode, "");
  }
}

export function redactMistaiError(error: unknown): MistaiError | MistlOriginNotAllowedError | AiConsentRequiredError | undefined {
  if (error instanceof MistlOriginNotAllowedError) return new MistlOriginNotAllowedError();
  return error instanceof MistaiError || error instanceof AiConsentRequiredError ? aiErrorFromCode(error.code) : undefined;
}

export function formatAiError(error: unknown, fallback?: string): string {
  const safe = redactMistaiError(error);
  if (safe instanceof MistlOriginNotAllowedError) {
    return localizedMessage("aiError_MISTL_ORIGIN_NOT_ALLOWED").replace("$1", extensionOrigin());
  }
  return safe ? localizedMessage(`aiError_${safe.code}`) : fallback ?? localizedMessage("aiErrorFallback");
}

export function aiRpcFailure(error: unknown, fallback: string): AiRpcFailure {
  const safe = redactMistaiError(error);
  return { ok: false, ...(safe && { code: safe.code }), error: formatAiError(safe, fallback) };
}
