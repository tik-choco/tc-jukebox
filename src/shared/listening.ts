/** Counts observed playback for the current song and reports it once. */
export class ListeningTracker {
  private key = "";
  private previousAt?: number;
  private wasPlaying = false;
  private playedMs = 0;
  private reported = false;

  constructor(private readonly thresholdMs = 30_000) {}

  sample(key: string, playing: boolean, now: number): boolean {
    if (key !== this.key) {
      this.reset();
      this.key = key;
    }
    if (!key || !Number.isFinite(now)) return false;
    if (playing && this.wasPlaying && this.previousAt !== undefined) {
      this.playedMs += Math.max(0, now - this.previousAt);
    }
    this.previousAt = now;
    this.wasPlaying = playing;
    if (!this.reported && this.playedMs >= this.thresholdMs) {
      this.reported = true;
      return true;
    }
    return false;
  }

  reset(): void {
    this.key = "";
    this.suspend();
    this.playedMs = 0;
    this.reported = false;
  }

  suspend(): void {
    this.previousAt = undefined;
    this.wasPlaying = false;
  }
}

/** Media Session has no genre field. Only treat YouTube metadata with a music cue as a track. */
export function isYouTubeMusicMetadata(artist: string, album?: string): boolean {
  return Boolean(album || /\s-\sTopic$/i.test(artist));
}

export function extractSpotifyTrackId(hrefs: Iterable<string>): string | undefined {
  for (const href of hrefs) {
    const uri = /^spotify:track:([A-Za-z0-9]{22})$/.exec(href);
    if (uri) return uri[1];
    try {
      const url = new URL(href, "https://open.spotify.com");
      if (url.protocol !== "https:" || url.hostname !== "open.spotify.com") continue;
      const path = /^\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})\/?$/.exec(url.pathname);
      if (path) return path[1];
    } catch { /* Ignore malformed links inside the player widget. */ }
  }
  return undefined;
}
