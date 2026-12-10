import { localizedMessage as t } from "./localized-message";
import { currentLyricIndex, MAX_LYRIC_CHARACTERS, MAX_LYRIC_LINES, parseLrc } from "./lrc";
import type { LyricLine } from "./lrc";
import type { LyricsTranslationDisplay, LyricsTranslationView } from "./lyrics-types";

/** Original text, then the reading and the translation in smaller type, all inside the row itself. */
function fillRow(row: HTMLElement, text: string, extra: LyricsTranslationDisplay | undefined) {
  if (!extra?.t && !extra?.r) { row.textContent = text; return; }
  const original = document.createElement("span");
  original.className = "lyric-original";
  original.textContent = text;
  row.replaceChildren(original);
  if (extra.r) {
    const reading = document.createElement("span");
    reading.className = "lyric-reading";
    reading.textContent = extra.r;
    row.append(reading);
  }
  if (extra.t) {
    const translation = document.createElement("span");
    translation.className = "lyric-translation";
    translation.textContent = extra.t;
    row.append(translation);
  }
}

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
  let data: { syncedLyrics?: string; plainLyrics?: string } | undefined;
  let message = "";
  let translation: LyricsTranslationDisplay[] | undefined;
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
  /** Plain lyrics split the same way the translation request splits them. */
  const plainLines = () => (data?.plainLyrics ?? "").slice(0, MAX_LYRIC_CHARACTERS).split("\n", MAX_LYRIC_LINES);
  const lineCount = () => lines.length || (data?.plainLyrics ? plainLines().length : 0);
  // Rows stay the only children of `content`, so `content.children[index]` still finds the synced line.
  function render() {
    content.replaceChildren();
    attribution.hidden = !data || (!lines.length && !data.plainLyrics);
    lines.forEach((line, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "lyric-line text";
      fillRow(row, line.text || "♪", translation?.[index]);
      row.addEventListener("click", () => onSeek(line.time));
      content.append(row);
    });
    if (lines.length) return;
    if (translation && data?.plainLyrics) {
      // With a translation, plain lyrics become one paragraph per line so each line carries its own result.
      plainLines().forEach((text, index) => {
        const row = document.createElement("p");
        row.className = "lyrics-plain-line";
        fillRow(row, text, translation?.[index]);
        content.append(row);
      });
      return;
    }
    const plain = document.createElement("p");
    plain.className = "lyrics-plain";
    plain.textContent = (data?.plainLyrics || message).slice(0, MAX_LYRIC_CHARACTERS)
      .split("\n", MAX_LYRIC_LINES).join("\n");
    content.append(plain);
  }
  return {
    element,
    show(next: { syncedLyrics?: string; plainLyrics?: string } | undefined, text = t("lyricsControllerNoLyricsFound")) {
      data = next;
      message = text;
      translation = undefined;
      lines = next?.syncedLyrics ? parseLrc(next.syncedLyrics) : [];
      current = -1;
      following = true;
      resume.hidden = true;
      render();
    },
    /** How many displayed lines a translation must cover. */
    lineCount,
    /** Puts results into their rows. A result for a different number of lines is refused. */
    translate(next: LyricsTranslationDisplay[] | undefined): boolean {
      if (next && (!data || next.length !== lineCount())) return false;
      translation = next;
      render();
      if (current >= 0) content.children[current]?.setAttribute("aria-current", "true");
      return true;
    },
    /** Hides or shows the readings and translations without touching the rows. */
    showTranslation(view: LyricsTranslationView) {
      element.classList.toggle("lyrics-hide-translation", !view.translation);
      element.classList.toggle("lyrics-hide-reading", !view.reading);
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
