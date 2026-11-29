import { FEATURE_WEIGHTS } from "./constants";
import { TAG_VOCABULARY, type TagVocabularyEntry } from "./tag-vocabulary-data";

export interface ResolvedTag {
  readonly key: string;
  readonly canonical?: string;
  readonly direct: readonly string[];
  readonly matched: readonly { readonly name: string; readonly weight: number }[];
  readonly parts?: readonly { readonly raw: string; readonly resolution: ResolvedTag }[];
}

const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Normalize vocabulary lookups and feature keys, without changing track identity. */
function vocabularyKey(tag: string): string {
  return tag.normalize("NFKC").toLowerCase().trim().replace(/^#+/, "")
    .replace(/[-‐‑‒–—―_]+/g, " ").replace(/&/g, " and ")
    .replace(/\bn\b/g, "and").replace(/[^\p{L}\p{N}'/]+/gu, " ").trim().replace(/\s+/g, " ")
    .replace(/\s*\/\s*/g, "/");
}

/** Build once. Japanese aliases participate only in whole-tag exact lookups. */
export function createTagVocabulary(entries: readonly TagVocabularyEntry[], cacheLimit = 4096) {
  if (entries.length > 500) throw new Error("Tag vocabulary exceeds 500 canonical names");
  const byName = new Map<string, TagVocabularyEntry>();
  const index = new Map<string, string>();
  let maxWords = 1;
  for (const entry of entries) {
    if (byName.has(entry.name)) throw new Error(`Duplicate canonical tag: ${entry.name}`);
    byName.set(entry.name, entry);
    for (const alias of [entry.name, ...entry.aliases]) {
      const key = vocabularyKey(alias);
      if (!key) throw new Error(`Empty tag alias: ${entry.name}`);
      const owner = index.get(key);
      if (owner && owner !== entry.name) throw new Error(`Duplicate tag alias: ${alias}`);
      index.set(key, entry.name);
      maxWords = Math.max(maxWords, key.split(" ").length);
    }
  }
  const positions = new Map<string, TagVocabularyEntry["position"]>();
  const visit = (name: string, ancestors: Set<string>): TagVocabularyEntry["position"] => {
    if (ancestors.has(name)) throw new Error(`Cyclic tag parent: ${name}`);
    if (positions.has(name)) return positions.get(name);
    const entry = byName.get(name);
    if (!entry) throw new Error(`Unknown tag parent: ${name}`);
    const path = new Set(ancestors).add(name);
    // Traverse parents even when this entry has coordinates, so cycles cannot hide.
    const inherited = entry.parent ? visit(entry.parent, path) : undefined;
    const position = entry.position ?? inherited;
    positions.set(name, position);
    return position;
  };
  for (const name of byName.keys()) visit(name, new Set());

  const memo = new Map<string, ResolvedTag>();
  let indexLookups = 0;
  function resolve(tag: string): ResolvedTag {
    const cached = memo.get(tag);
    if (cached) return cached;
    const key = vocabularyKey(tag);
    indexLookups++;
    const canonical = index.get(key);
    const components = !canonical && /[/／]/.test(tag)
      ? tag.split(/[/／]/).map(raw => raw.trim()).filter(Boolean)
      : undefined;
    const parts = components?.length
      ? Object.freeze(components.map(raw => Object.freeze({ raw, resolution: resolve(raw) })))
      : undefined;
    const matches = new Map<string, number>();
    const direct = new Map<string, { span: number; start: number }>();
    const add = (name: string, weight: number, span: number, start: number) => {
      const previous = direct.get(name);
      if (!previous || previous.span < span) direct.set(name, { span, start });
      matches.set(name, Math.max(matches.get(name) ?? 0, weight));
      const parent = byName.get(name)?.parent;
      if (parent) matches.set(parent, Math.max(matches.get(parent) ?? 0, FEATURE_WEIGHTS.parentTag));
    };
    if (canonical) add(canonical, FEATURE_WEIGHTS.exactOrUnresolvedTag, key.length, 0);
    else if (parts) {
      for (const { resolution } of parts) {
        for (const name of resolution.direct) direct.set(name, { span: 0, start: direct.size });
        for (const { name, weight } of resolution.matched) matches.set(name, Math.max(matches.get(name) ?? 0, weight));
      }
    } else {
      // Legacy English matches treated every non-[a-z0-9] character as a boundary.
      // Keep that coverage without admitting Japanese aliases as substrings.
      const partialKeys = new Set([key, key.replace(/[^a-z0-9/]+/g, " ").trim()]);
      for (const partialKey of partialKeys) {
        const words = partialKey ? partialKey.split(" ") : [];
        for (let start = 0; start < words.length; start++) {
          for (let length = Math.min(maxWords, words.length - start); length > 0; length--) {
            indexLookups++;
            const phrase = words.slice(start, start + length).join(" ");
            if (JAPANESE.test(phrase)) continue;
            const name = index.get(phrase);
            if (!name) continue;
            add(name, FEATURE_WEIGHTS.partialTag, phrase.length, start);
            start += length - 1;
            break;
          }
        }
        if (direct.size) break;
      }
    }
    const directNames = [...direct].sort((a, b) => b[1].span - a[1].span || a[1].start - b[1].start).map(([name]) => name);
    const result: ResolvedTag = Object.freeze({
      key,
      canonical,
      direct: Object.freeze(directNames),
      matched: Object.freeze([...matches].map(([name, weight]) => Object.freeze({ name, weight }))),
      ...(parts ? { parts } : {}),
    });
    if (cacheLimit > 0) {
      memo.set(tag, result);
      if (memo.size > cacheLimit) memo.delete(memo.keys().next().value!);
    }
    return result;
  }
  return {
    resolve,
    lookupPosition: (name: string) => positions.get(index.get(vocabularyKey(name)) ?? name),
    canonicalNames: Object.freeze([...byName.keys()]),
    get diagnostics() { return { memoSize: memo.size, indexLookups }; },
  };
}

const vocabulary = createTagVocabulary(TAG_VOCABULARY);
export const TAG_CANONICAL_NAMES = vocabulary.canonicalNames;
export const resolveTag = vocabulary.resolve;
export const lookupTagPosition = vocabulary.lookupPosition;

/** Aggregate exact aliases, including independently resolved slash components. */
export function canonicalTagNames(tag: string): readonly string[] {
  const resolved = resolveTag(tag);
  if (resolved.canonical) return [resolved.canonical];
  if (resolved.parts?.some(({ resolution }) => resolution.canonical)) {
    return [...new Set(resolved.parts.map(({ raw, resolution }) => resolution.canonical ?? raw))];
  }
  return [tag];
}
