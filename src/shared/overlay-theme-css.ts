const SELECTOR_SUFFIX = String.raw`((?:\[[^\]]*\]|:not\(\[[^\]]*\]\))*)`;
const PAIRED_SELECTOR = new RegExp(String.raw`:root${SELECTOR_SUFFIX}, :host\(${SELECTOR_SUFFIX.replace("*)", "+)")}\)`, "g");

/**
 * Retarget the page-level theme selectors (`:root` / `:host` pairs) to the element inside the closed shadow root,
 * so pages cannot read or rewrite the mini player's theme through the shared host element.
 */
export function overlayThemeCss(css: string): string {
  return css.replace(PAIRED_SELECTOR, ".theme-root$1").replaceAll(":root, :host", ".theme-root");
}
