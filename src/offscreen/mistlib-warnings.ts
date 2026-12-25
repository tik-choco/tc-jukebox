import { networkDiagnostics } from "../shared/network-diagnostics";

// These mistlib 0.8.0-beta.10 messages use web_sys::console directly,
// so the library's tracing level cannot route them.
export function routeMistlibWarnings(target: Pick<Console, "warn"> = console): void {
  const warn = target.warn.bind(target);
  target.warn = (...args: unknown[]) => {
    const [message] = args;
    if (args.length === 1 && typeof message === "string") {
      const reason = /^WasmNostrSignaler: non-UTF-8 binary frame: (?:invalid utf-8 sequence of \d+ bytes from index \d+|incomplete utf-8 byte sequence from index \d+)$/u.test(message)
        ? "invalid-relay-frame"
        : message === "WasmNostrSignaler: relay notice: rate limited" ? "rate-limit" : undefined;
      if (reason) {
        networkDiagnostics.record("p2p", "info", () => ({ event: "ignored", reason }));
        return;
      }
      if (/^WasmNostrSignaler: relay wss?:\/\/\S+ disconnected; reconnecting in \d+(?:\.\d+)?(?:ns|µs|ms|s)$/u.test(message)) {
        networkDiagnostics.record("p2p", "info", () => ({ event: "retry", reason: "relay-disconnected" }));
        return;
      }
    }
    warn(...args);
  };
}
