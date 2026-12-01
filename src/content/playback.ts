export function isYoutubeAd(playerClasses: Iterable<string>): boolean {
  const classes = new Set(playerClasses);
  return classes.has("ad-showing") || classes.has("ad-interrupting");
}

export function shouldReportEnded(state: { ad: boolean; urlVideoId: string; playingVideoId: string; duration: number; currentTime: number; mediaEnded?: boolean }): boolean {
  // Autoplay may update the URL before dispatching the old media's native
  // ended event. Only an actually ended element can bypass the URL check.
  return !state.ad && state.urlVideoId !== "" && state.playingVideoId !== "" && (state.urlVideoId === state.playingVideoId || state.mediaEnded === true)
    && Number.isFinite(state.duration) && state.duration > 0 && Number.isFinite(state.currentTime)
    && state.currentTime >= state.duration - 1.5;
}
