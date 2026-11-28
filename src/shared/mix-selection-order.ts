import { cosine, distance3, normalizeTag, tasteProfile, trackPosition, trackVector } from "../core/features";
import type { MixCandidate, MixMember } from "./mix-selection";
import { findFeasibleMix } from "./mix-selection-constraints";

/** Assign each selected song to exactly one owner, moving shared songs when needed. */
export function selectMixTracks(candidates: readonly MixCandidate[], members: readonly MixMember[], count: number, seed: readonly MixCandidate[] = []): MixCandidate[] {
  const uniqueMembers = [...new Map(members.map(member => [member.id, member])).values()];
  const size = Math.min(candidates.length, Math.max(0, Math.floor(count)));
  if (!size || !uniqueMembers.length) return [];
  const vectors = candidates.map(candidate => trackVector(candidate.track));
  const scores = new Map(uniqueMembers.map(member => {
    const profile = tasteProfile(member.library.filter(entry => !entry.friendHidden).map(entry => ({
      ...entry, disliked: entry.disliked ?? false, skips: entry.skips ?? 0, addedAt: 0, shared: false,
    })));
    return [member.id, candidates.map((candidate, index) => cosine(profile.vector, vectors[index])
      + (candidate.likedBy.includes(member.id) ? 0.5 : 0))];
  }));
  const preferences = new Map(uniqueMembers.map(({ id }) => [id, candidates.flatMap((candidate, index) =>
    candidate.owners.includes(id) ? [index] : []).sort((a, b) => scores.get(id)![b] - scores.get(id)![a] || a - b)]));
  const assigned = new Map<number, string>();
  const proposal: MixCandidate[] = [];
  for (const selected of seed.slice(0, size)) {
    const index = candidates.findIndex(candidate => candidate.key === selected.key);
    if (index < 0 || assigned.has(index)) continue;
    const owner = uniqueMembers.filter(member => candidates[index].owners.includes(member.id)).sort((a, b) =>
      [...assigned.values()].filter(id => id === a.id).length - [...assigned.values()].filter(id => id === b.id).length)[0];
    if (owner) {
      assigned.set(index, owner.id);
      proposal.push(candidates[index]);
    }
  }
  const minimum = Math.floor(size / uniqueMembers.length);
  const target = Math.ceil(size / uniqueMembers.length);
  const ceilings = [...new Set([Math.max(0, Math.ceil(size / uniqueMembers.length - 2)), minimum, target,
    Math.floor(size / uniqueMembers.length + 2)])];
  function addFor(memberId: string, visited: Set<number>, canAdd?: (index: number) => boolean): boolean {
    for (const index of preferences.get(memberId) ?? []) {
      if (visited.has(index)) continue;
      visited.add(index);
      const owner = assigned.get(index);
      if (owner ? addFor(owner, visited, canAdd) : !canAdd || canAdd(index)) {
        assigned.set(index, memberId);
        return true;
      }
    }
    return false;
  }
  while (assigned.size < size) {
    const counts = new Map(uniqueMembers.map(member => [member.id, [...assigned.values()].filter(id => id === member.id).length]));
    const satisfaction = (id: string) => [...assigned.keys()].reduce((sum, index) => sum + scores.get(id)![index], 0);
    const rankedMembers = [...uniqueMembers].sort((a, b) => satisfaction(a.id) - satisfaction(b.id)
      || counts.get(a.id)! - counts.get(b.id)!);
    let added = false;
    for (const ceiling of ceilings) {
      for (const member of rankedMembers) {
        if (counts.get(member.id)! >= ceiling) continue;
        if (addFor(member.id, new Set())) { added = true; break; }
      }
      if (added) break;
    }
    // Sparse libraries can make equal contribution impossible. Preserve all available music.
    if (!added) {
      for (const member of rankedMembers) {
        if (addFor(member.id, new Set())) { added = true; break; }
      }
    }
    if (!added) break;
  }
  // AI choices remain proposals. Exchange songs or shared ownership until feasible quotas hold.
  const lower = Math.max(0, Math.ceil(size / uniqueMembers.length - 2));
  const upper = Math.floor(size / uniqueMembers.length + 2);
  while (true) {
    const counts = new Map(uniqueMembers.map(member => [member.id, [...assigned.values()].filter(id => id === member.id).length]));
    const excess = uniqueMembers.some(member => counts.get(member.id)! > upper);
    const receivers = uniqueMembers.filter(member => counts.get(member.id)! < (excess ? upper : lower))
      .sort((a, b) => counts.get(a.id)! - counts.get(b.id)!);
    const donors = [...assigned].reverse().filter(([, owner]) => counts.get(owner)! > (excess ? upper : lower));
    const changed = receivers.some(member => donors.some(([index, owner]) => {
      assigned.delete(index);
      if (addFor(member.id, new Set())) return true;
      assigned.set(index, owner);
      return false;
    }));
    if (!changed) break;
  }
  repairArtistBalance(assigned, candidates, scores, proposal, (index, canAdd) => {
    const owner = assigned.get(index)!;
    assigned.delete(index);
    if (addFor(owner, new Set([index]), canAdd)) return true;
    assigned.set(index, owner);
    return false;
  });
  const ordered = orderMixTracks([...assigned].map(([index, contributor]) => ({ ...candidates[index], contributor })), proposal);
  const counts = new Map(uniqueMembers.map(member => [member.id, ordered.filter(candidate => candidate.contributor === member.id).length]));
  const balanced = [...counts.values()].every(count => count >= lower && count <= upper);
  const varied = ordered.every((candidate, index) => !index
    || normalizeTag(candidate.track.artist) !== normalizeTag(ordered[index - 1].track.artist));
  if (ordered.length === size && balanced && varied) return ordered;
  const preferred = [...new Map([...proposal, ...ordered, ...candidates].map(candidate => [candidate.key, candidate])).values()];
  const feasible = findFeasibleMix(preferred, uniqueMembers.map(member => member.id), size);
  if (feasible) return orderMixTracks(feasible, proposal);
  return proposal.length ? selectMixTracks(candidates, members, count) : ordered;
}

function repairArtistBalance(assigned: Map<number, string>, candidates: readonly MixCandidate[],
  scores: Map<string, number[]>, seed: readonly MixCandidate[],
  replace: (index: number, canAdd: (index: number) => boolean) => boolean): void {
  const artist = (index: number) => normalizeTag(candidates[index].track.artist);
  const priorities = new Map(seed.map((candidate, index) => [candidate.key, index]));
  const ceiling = Math.ceil(assigned.size / 2);
  while (true) {
    const counts = new Map<string, number>();
    for (const index of assigned.keys()) {
      counts.set(artist(index), (counts.get(artist(index)) ?? 0) + 1);
    }
    const crowded = [...counts].find(([, count]) => count > ceiling)?.[0];
    if (crowded === undefined) return;
    const replaceable = [...assigned].filter(([index]) => artist(index) === crowded)
      .sort(([a, ownerA], [b, ownerB]) => (priorities.get(candidates[b].key) ?? Infinity) - (priorities.get(candidates[a].key) ?? Infinity)
        || scores.get(ownerA)![a] - scores.get(ownerB)![b]);
    const changed = replaceable.some(([index]) => replace(index, replacement => {
      const name = artist(replacement);
      return (counts.get(name) ?? 0) < ceiling;
    }));
    if (!changed) return;
  }
}

/** Nearest-neighbor walk, retaining enough artist variety to finish without repeats. */
export function orderMixTracks(candidates: readonly MixCandidate[], proposal: readonly MixCandidate[] = []): MixCandidate[] {
  const result: MixCandidate[] = [];
  const priorities = new Map(proposal.map((candidate, index) => [candidate.key, index]));
  const remaining = [...candidates];
  const artist = (candidate: MixCandidate) => normalizeTag(candidate.track.artist);
  while (remaining.length) {
    const previous = result.at(-1);
    const alternatives = remaining.filter(candidate => !previous || artist(candidate) !== artist(previous));
    const feasible = alternatives.filter(candidate => {
      const counts = new Map<string, number>();
      for (const other of remaining) {
        if (other === candidate) continue;
        counts.set(artist(other), (counts.get(artist(other)) ?? 0) + 1);
      }
      const slots = remaining.length - 1;
      return [...counts].every(([name, count]) => count <= (name === artist(candidate) ? Math.floor(slots / 2) : Math.ceil(slots / 2)));
    });
    const pool = feasible.length ? feasible : alternatives.length ? alternatives : remaining;
    const position = previous ? trackPosition(previous.track) : undefined;
    const next = [...pool].sort((a, b) => (priorities.get(a.key) ?? Infinity) - (priorities.get(b.key) ?? Infinity)
      || (position ? distance3(position, trackPosition(a.track)) - distance3(position, trackPosition(b.track)) : 0))[0];
    result.push(next);
    remaining.splice(remaining.indexOf(next), 1);
  }
  return result;
}
