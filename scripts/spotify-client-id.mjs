export function validateSpotifyClientId(value = "") {
  if (typeof value !== "string" || (value !== "" && (value.length !== 32 || !/^[0-9a-f]{32}$/i.test(value)))) {
    throw new Error("TCJB_SPOTIFY_CLIENT_ID は 32 桁の 16 進文字で設定してください。");
  }
  return value;
}
