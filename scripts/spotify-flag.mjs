/** Parses TCJB_SPOTIFY. Unset or empty means "off" (Spotify integration is not shipped by default). */
export function parseSpotifyFlag(value) {
  if (value === undefined || value === "") return false;
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (["on", "1", "true"].includes(normalized)) return true;
  if (["off", "0", "false"].includes(normalized)) return false;
  throw new Error("TCJB_SPOTIFY は on / off (または 1 / 0、true / false) で設定してください。");
}

const SPOTIFY_HOST = /(^|[/.*])(?:open|api|accounts)\.spotify\.com/i;

/** Returns a copy of the manifest without Spotify permissions, hosts and content-script matches. */
export function stripSpotifyFromManifest(manifest) {
  const isSpotify = (pattern) => typeof pattern === "string" && SPOTIFY_HOST.test(pattern);
  const next = { ...manifest };
  next.permissions = (manifest.permissions ?? []).filter((permission) => permission !== "identity");
  for (const group of ["host_permissions", "optional_host_permissions"]) {
    if (Array.isArray(manifest[group])) next[group] = manifest[group].filter((pattern) => !isSpotify(pattern));
  }
  next.content_scripts = (manifest.content_scripts ?? [])
    .map((script) => ({ ...script, matches: (script.matches ?? []).filter((pattern) => !isSpotify(pattern)) }))
    .filter((script) => script.matches.length > 0);
  return next;
}

/** Problems left in a manifest that should be Spotify-free. */
export function spotifyManifestProblems(manifest) {
  const problems = [];
  if (manifest?.permissions?.includes("identity")) problems.push("permission identity");
  const patterns = [
    ...(manifest?.host_permissions ?? []), ...(manifest?.optional_host_permissions ?? []),
    ...(manifest?.content_scripts ?? []).flatMap((script) => script.matches ?? []),
  ];
  for (const pattern of patterns) if (typeof pattern === "string" && /spotify\.com/i.test(pattern)) problems.push(pattern);
  return problems;
}
