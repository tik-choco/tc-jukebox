import { MistaiError } from "@tik-choco/mistai";
import { AiConsentRequiredError, aiErrorFromCode, formatAiError, MistlOriginNotAllowedError, redactMistaiError } from "./ai-errors";
import { isLocalizedError, isMessageKey, localizedMessage as t, type MessageKey } from "./localized-message";

export class AppError extends Error {
  readonly code: MessageKey;
  readonly params: readonly (string | number)[];
  readonly detailCode?: MessageKey;

  constructor(code: MessageKey, ...params: (string | number)[]) {
    super(code);
    this.name = "AppError";
    this.code = code;
    this.params = params;
  }
}

export class CompositionAppError extends AppError {
  override readonly detailCode?: MessageKey;

  constructor(code: MessageKey, detailCode?: MessageKey, ...params: (string | number)[]) {
    super(code, ...params);
    this.name = "CompositionAppError";
    this.detailCode = detailCode;
  }
}

export interface AppErrorReply {
  ok: false;
  errorCode: MessageKey;
  errorParams?: (string | number)[];
  errorDetailCode?: MessageKey;
  error: string;
}

export function appErrorReply(error: unknown, fallbackCode: MessageKey): AppErrorReply {
  if (error instanceof AppError) {
    return {
      ok: false,
      errorCode: error.code,
      ...(error.params.length ? { errorParams: [...error.params] } : {}),
      ...(error.detailCode ? { errorDetailCode: error.detailCode } : {}),
      error: error.code,
    };
  }
  if (isLocalizedError(error)) {
    const params = Array.isArray(error.params) ? error.params : [];
    return {
      ok: false,
      errorCode: error.code,
      ...(params.length ? { errorParams: [...params] } : {}),
      error: error.code,
    };
  }
  if (error instanceof Error && isMessageKey(error.message)) {
    return { ok: false, errorCode: error.message, error: error.message };
  }
  return { ok: false, errorCode: fallbackCode, error: fallbackCode };
}

/** Pure offscreen error serializer for mistai errors (never touches chrome.i18n). */
export function aiErrorReply(error: unknown, fallbackCode: MessageKey) {
  const safe = redactMistaiError(error);
  if (safe) return { ok: false as const, code: safe.code, error: safe.code };
  return { ok: false as const, errorCode: fallbackCode, error: fallbackCode };
}

type ErrorLikeReply = {
  code?: unknown;
  errorCode?: unknown;
  errorParams?: unknown;
  errorDetailCode?: unknown;
  error?: unknown;
};

function paramsArray(raw: unknown): (string | number)[] {
  return Array.isArray(raw)
    ? raw.filter((value): value is string | number => typeof value === "string" || typeof value === "number")
    : [];
}

function formatCodeWithDetail(code: MessageKey, params: readonly (string | number)[], detailCode: unknown): string {
  const base = t(code, ...params);
  return isMessageKey(detailCode) ? `${base} ${t(detailCode)}` : base;
}

/**
 * Format AppError, typed IPC error replies, Mistai errors, or legacy raw strings
 * in the active UI locale. Unknown legacy strings pass through unchanged.
 */
export function formatAppError(input: unknown, fallbackCode: MessageKey = "dashboardFailed"): string {
  if (input instanceof MistlOriginNotAllowedError || input instanceof AiConsentRequiredError || input instanceof MistaiError) {
    return formatAiError(input);
  }
  if (input instanceof AppError) {
    return formatCodeWithDetail(input.code, input.params, input.detailCode);
  }
  if (isLocalizedError(input)) {
    const params = Array.isArray(input.params) ? input.params : [];
    return t(input.code, ...params);
  }
  if (input && typeof input === "object" && !(input instanceof Error)) {
    const reply = input as ErrorLikeReply;
    const aiError = aiErrorFromCode(reply.code);
    if (aiError) return formatAiError(aiError);
    if (isMessageKey(reply.errorCode)) {
      return formatCodeWithDetail(reply.errorCode, paramsArray(reply.errorParams), reply.errorDetailCode);
    }
    if (typeof reply.error === "string" && reply.error) {
      return isMessageKey(reply.error)
        ? formatCodeWithDetail(reply.error, paramsArray(reply.errorParams), reply.errorDetailCode)
        : reply.error;
    }
  }
  if (input instanceof Error) {
    if (isMessageKey(input.message)) return t(input.message);
    return input.message || t(fallbackCode);
  }
  if (typeof input === "string" && input) {
    return isMessageKey(input) ? t(input) : input;
  }
  return t(fallbackCode);
}
