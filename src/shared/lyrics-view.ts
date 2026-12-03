import { localizedMessage as t } from "./localized-message";
import { currentLyricIndex, MAX_LYRIC_CHARACTERS, MAX_LYRIC_LINES, parseLrc } from "./lrc";
import type { LyricLine } from "./lrc";

export function createLyricsView(onSeek: (time: number) => void) {
  const element = document.createElement("section");
  element.className = "lyrics-view";
  element.setAttribute("aria-label", t("lyricsHeading"));
  const resume = document.createElement("button");
  resume.type = "button";
  resume.className = "tonal lyrics-resume";
  resume.textContent = t("lyricsViewJumpToCurrentLine");
  resume.hidden = true;
  const content = document.createElement("div");
  content.className = "lyrics-content";
  content.tabIndex = 0;
  const attribution = document.createElement("p");
  attribution.className = "lyrics-attribution";
  attribution.textContent = t("lyricsViewLyricsLRCLIB");
  attribution.hidden = true;
  element.append(resume, content, attribution);
  let lines: LyricLine[] = [];
  let current = -1;
  let following = true;
  let programmatic = false;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  const scrollToCurrent = () => {
    const node = content.children[current] as HTMLElement | undefined;
    if (!following || !node) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    programmatic = true;
    const top = node.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
    content.scrollTo?.({ top: Math.max(0, top - content.clientHeight / 2 + node.clientHeight / 2), behavior: reduced ? "instant" : "smooth" });
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => { programmatic = false; }, reduced ? 0 : 600);
  };
  const pause = () => { following = false; resume.hidden = lines.length === 0; };
  content.addEventListener("wheel", pause, { passive: true });
  content.addEventListener("touchmove", pause, { passive: true });
  content.addEventListener("pointerdown", event => { if (event.target === content) pause(); });
  content.addEventListener("keydown", event => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) pause();
  });
  content.addEventListener("scroll", () => { if (!programmatic) pause(); });
  resume.addEventListener("click", () => { following = true; resume.hidden = true; scrollToCurrent(); });
  return {
    element,
    show(data: { syncedLyrics?: string; plainLyrics?: string } | undefined, message = t("lyricsControllerNoLyricsFound")) {
      lines = data?.syncedLyrics ? parseLrc(data.syncedLyrics) : [];
      current = -1;
      following = true;
      resume.hidden = true;
      content.replaceChildren();
      attribution.hidden = !data || (!lines.length && !data.plainLyrics);
      for (const line of lines) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "lyric-line text";
        row.textContent = line.text || "♪";
        row.addEventListener("click", () => onSeek(line.time));
        content.append(row);
      }
      if (!lines.length) {
        const plain = document.createElement("p");
        plain.className = "lyrics-plain";
        plain.textContent = (data?.plainLyrics || message).slice(0, MAX_LYRIC_CHARACTERS)
          .split("\n", MAX_LYRIC_LINES).join("\n");
        content.append(plain);
      }
    },
    update(position: number) {
      const index = currentLyricIndex(lines, position);
      if (index === current) return;
      content.children[current]?.removeAttribute("aria-current");
      current = index;
      content.children[current]?.setAttribute("aria-current", "true");
      scrollToCurrent();
    },
    destroy() { clearTimeout(scrollTimer); element.remove(); },
  };
}
