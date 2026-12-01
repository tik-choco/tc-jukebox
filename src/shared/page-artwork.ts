// A small, re-encoded thumbnail can cross extension ports without exposing a
// provider URL (or its video ID) to the receiving document's resource timings.
const maxThumbnailLength = 48 * 1024;

export function localPageArtwork(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > maxThumbnailLength) return;
  if (/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return value;
}
