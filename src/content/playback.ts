export function isYoutubeAd(playerClasses: Iterable<string>): boolean {
  const classes = new Set(playerClasses);
  return classes.has("ad-showing") || classes.has("ad-interrupting");
}

export function shouldReportEnded(state: { ad: boolean; urlVideoId: string; playingVideoId: string; duration: number; currentTime: number }): boolean {
  return !state.ad && state.urlVideoId !== "" && state.urlVideoId === state.playingVideoId
    && Number.isFinite(state.duration) && state.duration > 0 && Number.isFinite(state.currentTime)
    && state.currentTime >= state.duration - 1.5;
}
