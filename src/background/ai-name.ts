import { normalizeTag } from "../core/features";
import type { LibraryEntry } from "../core/types";
import type { AiNameProposal } from "../shared/ai-config";
import { lookupItunes } from "../shared/metadata";
import type { MetadataDeps } from "../shared/metadata";

export interface AiNameSource {
  title: string;
  channel: string;
  durationSec?: number;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function tokens(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * needle が haystack に「語として」現れるか。英数字は単語境界で連続一致、CJK を含む語は 2 文字以上の部分一致。
 * 「U」が「Unrelated」に含まれる、のような短い部分文字列だけの一致は通さない。
 */
export function containsPhrase(haystack: string, needle: string): boolean {
  const h = normalizeTag(haystack);
  const n = normalizeTag(needle);
  if (!n) return false;
  if (CJK.test(n)) return [...n.replace(/\s+/g, "")].length >= 2 && h.replace(/\s+/g, "").includes(n.replace(/\s+/g, ""));
  const want = tokens(n);
  const have = tokens(h);
  if (!want.length) return false;
  for (let i = 0; i + want.length <= have.length; i++) {
    if (want.every((token, j) => have[i + j] === token)) return true;
  }
  return false;
}

function correspondsToSource(source: AiNameSource, name: AiNameProposal): boolean {
  return containsPhrase(source.title, name.title)
    && (containsPhrase(source.title, name.artist) || containsPhrase(source.channel, name.artist));
}

export async function verifyAiName(
  entry: LibraryEntry,
  proposal: AiNameProposal,
  metadata: MetadataDeps,
  source: AiNameSource = { title: entry.track.title, channel: entry.track.artist, durationSec: entry.track.durationSec },
): Promise<AiNameProposal | undefined> {
  if (!entry.aiTitleFallback || !proposal.artist || !proposal.title) return;
  if (!normalizeTag(proposal.artist) || !normalizeTag(proposal.title) || !correspondsToSource(source, proposal)) return;

  const match = await metadata.itunesQueue(() => lookupItunes(proposal.artist, proposal.title, metadata.fetchImpl));
  // iTunes が返した正規名も元動画と対応していること (提案「U / One」→ iTunes「U2 / One」のような差し替えを防ぐ)
  if (!match?.trusted || !correspondsToSource(source, match)) return;
  const sourceDuration = source.durationSec;
  const matchDuration = match.durationSec;
  if (typeof sourceDuration === "number" && Number.isFinite(sourceDuration) && sourceDuration > 0
    && typeof matchDuration === "number" && Number.isFinite(matchDuration) && matchDuration > 0
    && Math.abs(sourceDuration - matchDuration) > 20) return;
  return { artist: match.artist, title: match.title };
}
