import { formatMistaiError, MESSAGES_JA, MistaiError, type MistaiErrorCode } from "@tik-choco/mistai";

export type AiRpcFailure = { ok: false; code?: MistaiErrorCode; error: string };

export function aiErrorFromCode(code: unknown): MistaiError | undefined {
  if (typeof code === "string" && Object.hasOwn(MESSAGES_JA.errors, code)) {
    return new MistaiError(code as MistaiErrorCode, "");
  }
}

export function redactMistaiError(error: unknown): MistaiError | undefined {
  return error instanceof MistaiError ? aiErrorFromCode(error.code) : undefined;
}

export function aiRpcFailure(error: unknown, fallback: string): AiRpcFailure {
  const safe = redactMistaiError(error);
  return { ok: false, ...(safe && { code: safe.code }), error: formatMistaiError(safe, MESSAGES_JA, fallback) };
}
