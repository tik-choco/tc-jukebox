export function isYoutubeAd(playerClasses: Iterable<string>): boolean {
  const classes = new Set(playerClasses);
  return classes.has("ad-showing") || classes.has("ad-interrupting");
}
