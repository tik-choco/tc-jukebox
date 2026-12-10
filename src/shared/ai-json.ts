/** Parses an AI reply as JSON: a whole code fence first, then the outermost braces. */
export function parseJsonObject(raw: string): unknown {
  const fenced = /^\s*(```|~~~)[a-z]*[^\S\n]*\n?([\s\S]*?)\n?\s*\1\s*$/i.exec(raw);
  const text = (fenced ? fenced[2] : raw).trim();
  try { return JSON.parse(text); } catch { /* Fall back to the outermost braces below. */ }
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return; }
}
