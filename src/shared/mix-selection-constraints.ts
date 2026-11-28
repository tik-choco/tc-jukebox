import { normalizeTag } from "../core/features";
import type { MixCandidate } from "./mix-selection";

interface Edge {
  to: number;
  remaining: number;
  reverse: number;
}

/** Find a feasible selection when local ranking and replacements leave a constraint unmet. */
export function findFeasibleMix(candidates: readonly MixCandidate[], memberIds: readonly string[], size: number): MixCandidate[] | undefined {
  const average = size / memberIds.length;
  const minimum = Math.max(0, Math.ceil(average - 2));
  const maximum = Math.floor(average + 2);
  const source = 0;
  const members = new Map(memberIds.map((id, index) => [id, index + 1]));
  const trackStart = members.size + 1;
  const artists = candidates.map(candidate => normalizeTag(candidate.track.artist));
  const artistNodes = new Map([...new Set(artists)].map((name, index) => [name, trackStart + candidates.length + index]));
  const sink = trackStart + candidates.length + artistNodes.size;
  const graph: Edge[][] = Array.from({ length: sink + 1 }, () => []);

  function connect(from: number, to: number, capacity: number): Edge {
    const edge = { to, remaining: capacity, reverse: graph[to].length };
    graph[to].push({ to: from, remaining: 0, reverse: graph[from].length });
    graph[from].push(edge);
    return edge;
  }

  const quotas = [...members.values()].map(node => connect(source, node, minimum));
  const ownership = candidates.map((candidate, index) => {
    const trackNode = trackStart + index;
    connect(trackNode, artistNodes.get(artists[index])!, 1);
    return candidate.owners.flatMap(id => {
      const memberNode = members.get(id);
      return memberNode === undefined ? [] : [{ id, edge: connect(memberNode, trackNode, 1) }];
    });
  });
  for (const artistNode of artistNodes.values()) connect(artistNode, sink, Math.ceil(size / 2));

  function selectOne(): boolean {
    const path = new Map<number, { from: number; edge: Edge }>();
    const queue = [source];
    for (let head = 0; head < queue.length && !path.has(sink); head++) {
      const from = queue[head];
      for (const edge of graph[from]) {
        if (!edge.remaining || edge.to === source || path.has(edge.to)) continue;
        path.set(edge.to, { from, edge });
        queue.push(edge.to);
        if (edge.to === sink) break;
      }
    }
    if (!path.has(sink)) return false;
    for (let node = sink; node !== source;) {
      const { from, edge } = path.get(node)!;
      edge.remaining--;
      graph[node][edge.reverse].remaining++;
      node = from;
    }
    return true;
  }

  // Fill every lower quota first. Later paths can reroute tracks through other
  // members without going back to the source and reducing a member's quota.
  let selected = 0;
  for (; selected < minimum * members.size; selected++) if (!selectOne()) return undefined;
  for (const quota of quotas) quota.remaining += maximum - minimum;
  for (; selected < size; selected++) if (!selectOne()) return undefined;

  return candidates.flatMap((candidate, index) => {
    const owner = ownership[index].find(({ edge }) => edge.remaining === 0);
    return owner ? [{ ...candidate, contributor: owner.id }] : [];
  });
}
