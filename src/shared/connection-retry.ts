export const MAX_CONNECTION_RETRIES = 10;

export function connectionRetryDelay(attempt: number, initialMs: number, maxMs = 300_000): number {
  return Math.min(maxMs, initialMs * 2 ** attempt);
}
