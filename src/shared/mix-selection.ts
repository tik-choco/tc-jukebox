import { canonicalTagNames } from "../core/tag-vocabulary";
import { trackKeys } from "../core/recommender";
import type { Track } from "../core/types";
import type { FriendTrack } from "./friends";
export { orderMixTracks, selectMixTracks } from "./mix-selection-order";

export interface MixMember {
  id: string;
  name: string;
  library: readonly (FriendTrack & { disliked?: boolean; friendHidden?: boolean; aliasKeys?: string[]; skips?: number })[];
}

export interface MixCandidate {
  key: string;
  track: Track;
  owners: string[];
  likedBy: string[];
  plays: number;
  contributor?: string;
}

/** Keep identifiers local. A connected set of matching aliases represents one song. */
export function buildMixCandidates(members: readonly MixMember[], limit = 200): MixCandidate[] {
  type Group = MixCandidate & { aliases: Set<string> };
  const groups = new Set<Group>();
  const byAlias = new Map<string, Group>();
  const banned = new Set(members.filter(member => member.id === "self").flatMap(member =>
    member.library.filter(entry => entry.disliked).flatMap(entry => [...trackKeys(entry.track), ...(entry.aliasKeys ?? [])])));
  for (const member of members) {
    for (const entry of member.library) {
      if (entry.disliked || entry.friendHidden) continue;
      const aliases = new Set([...trackKeys(entry.track), ...(entry.aliasKeys ?? [])]);
      const matches = [...new Set([...aliases].map(key => byAlias.get(key)).filter((group): group is Group => !!group))];
      matches.sort((a, b) => b.aliases.size - a.aliases.size);
      const merged = matches[0] ?? { key: entry.track.id, track: entry.track, owners: [], likedBy: [], plays: 0, aliases: new Set<string>() };
      const owners = new Set([...merged.owners, member.id]);
      const likedBy = new Set([...merged.likedBy, ...(entry.liked ? [member.id] : [])]);
      merged.plays += Math.max(0, entry.plays);
      let track = merged.track.youtubeId ? merged.track : entry.track;
      const tags = new Set([...merged.track.tags, ...entry.track.tags]);
      for (const group of matches.slice(1)) {
        group.aliases.forEach(key => { merged.aliases.add(key); byAlias.set(key, merged); });
        group.owners.forEach(id => owners.add(id));
        group.likedBy.forEach(id => likedBy.add(id));
        merged.plays += group.plays;
        if (!track.youtubeId && group.track.youtubeId) track = group.track;
        group.track.tags.forEach(tag => tags.add(tag));
        groups.delete(group);
      }
      for (const key of aliases) { merged.aliases.add(key); byAlias.set(key, merged); }
      Object.assign(merged, { key: track.id, track: { ...track, tags: [...tags] }, owners: [...owners], likedBy: [...likedBy] });
      groups.add(merged);
    }
  }
  const ranked = [...groups].filter(group => ![...group.aliases].some(key => banned.has(key)))
    .sort((a, b) => priority(b) - priority(a) || a.key.localeCompare(b.key));
  const cap = Math.max(0, Math.min(200, Math.floor(limit)));
  if (ranked.length <= cap) return ranked.map(({ aliases: _, ...candidate }) => candidate);
  // Reserve ranked candidates for every member before filling the global ranking.
  const selected = new Set<Group>();
  const quota = Math.floor(cap / Math.max(1, members.length));
  for (const member of members) {
    for (const candidate of ranked.filter(candidate => candidate.owners.includes(member.id)).slice(0, quota)) {
      selected.add(candidate);
    }
  }
  for (const candidate of ranked) {
    if (selected.size >= cap) break;
    selected.add(candidate);
  }
  return [...selected].map(({ aliases: _, ...candidate }) => candidate);
}

function priority(candidate: MixCandidate): number {
  return candidate.likedBy.length * 4 + candidate.owners.length * 3 + Math.log1p(candidate.plays);
}

export function mixTopTags(member: MixMember): string[] {
  const tags = new Map<string, number>();
  for (const entry of member.library) {
    if (entry.disliked || entry.friendHidden) continue;
    const canonical = new Set(entry.track.tags.flatMap(canonicalTagNames));
    for (const tag of canonical) {
      tags.set(tag, (tags.get(tag) ?? 0) + (entry.liked ? 2 : 1));
    }
  }
  return [...tags].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([tag]) => tag);
}
