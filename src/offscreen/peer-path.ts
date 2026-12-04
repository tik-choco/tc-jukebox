import { networkDiagnostics } from "../shared/network-diagnostics";

const candidateTypes = new Set(["host", "srflx", "prflx", "relay"]);

type StatsLike = { id?: unknown; type?: unknown; [key: string]: unknown };
type StatsSource = Iterable<StatsLike> | { forEach(callback: (value: StatsLike) => void): void };

export interface PeerPath {
  event: "peer-path";
  connection: "direct" | "relayed";
  localCandidateType: string;
  remoteCandidateType: string;
  durationMs?: number;
}

function collect(report: StatsSource): StatsLike[] {
  const values: StatsLike[] = [];
  if (Symbol.iterator in report) {
    // RTCStatsReport iterates [id, stats] pairs; plain fixtures may iterate stats objects directly.
    for (const item of report as Iterable<unknown>) {
      const value = Array.isArray(item) ? item[1] : item;
      if (value && typeof value === "object") values.push(value as StatsLike);
    }
  } else report.forEach(value => { if (value && typeof value === "object") values.push(value); });
  return values;
}

function selectedPair(stats: StatsLike[]): StatsLike | undefined {
  const byId = new Map<unknown, StatsLike>(stats.map(value => [value.id, value] as const));
  for (const transport of stats) {
    if (transport.type !== "transport" || typeof transport.selectedCandidatePairId !== "string") continue;
    const pair = byId.get(transport.selectedCandidatePairId);
    if (pair?.type === "candidate-pair") return pair;
  }
  return stats.find(value => value.type === "candidate-pair" && value.selected === true)
    ?? stats.find(value => value.type === "candidate-pair" && value.nominated === true && value.state === "succeeded");
}

/**
 * Maps WebRTC stats to the selected path's candidate types. Only fixed candidate type names
 * are copied: addresses, ports, foundations and candidate IDs never leave this function.
 */
export function peerPathFromStats(report: StatsSource, durationMs?: number): PeerPath | undefined {
  const stats = collect(report);
  const pair = selectedPair(stats);
  if (!pair) return undefined;
  const typeOf = (id: unknown, kind: string) => {
    const candidate = stats.find(value => value.id === id && value.type === kind);
    const type = candidate?.candidateType;
    return typeof type === "string" && candidateTypes.has(type) ? type : undefined;
  };
  const localCandidateType = typeOf(pair.localCandidateId, "local-candidate");
  const remoteCandidateType = typeOf(pair.remoteCandidateId, "remote-candidate");
  if (!localCandidateType || !remoteCandidateType) return undefined;
  const connection = localCandidateType === "relay" || remoteCandidateType === "relay" ? "relayed" : "direct";
  return {
    event: "peer-path", connection, localCandidateType, remoteCandidateType,
    ...(typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs: Math.round(durationMs) } : {}),
  };
}

type PeerConnectionTarget = { RTCPeerConnection?: typeof RTCPeerConnection };
type RecordPath = (path: PeerPath) => void;

const defaultRecord: RecordPath = path => networkDiagnostics.record("p2p", "info", () => ({ ...path }));
const installed = new WeakSet<object>();

/**
 * Wraps the page's RTCPeerConnection so every connection mistlib creates logs one
 * "peer-path" entry when it first connects. Install before mistlib opens connections.
 */
export function observePeerPaths(target: PeerConnectionTarget = globalThis as PeerConnectionTarget, record: RecordPath = defaultRecord,
  enabled: () => boolean = () => networkDiagnostics.enabled, now: () => number = () => performance.now()): void {
  const Native = target.RTCPeerConnection;
  if (typeof Native !== "function" || installed.has(Native)) return;
  class ObservedPeerConnection extends Native {
    constructor(...args: ConstructorParameters<typeof RTCPeerConnection>) {
      super(...args);
      const started = now();
      let logged = false;
      const check = () => {
        if (logged || this.connectionState !== "connected") return;
        logged = true;
        this.removeEventListener("connectionstatechange", check);
        if (!enabled()) return;
        const durationMs = now() - started;
        this.getStats().then(report => {
          const path = peerPathFromStats(report, durationMs);
          if (path) record(path);
        }, () => { /* Diagnostics must not affect the connection. */ });
      };
      this.addEventListener("connectionstatechange", check);
    }
  }
  installed.add(ObservedPeerConnection);
  target.RTCPeerConnection = ObservedPeerConnection;
}
