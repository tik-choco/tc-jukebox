import { useLayoutEffect, useState } from "preact/hooks";
import { brandPaths, standardBrandPaths, themeBrandPaths } from "./brand-paths";

type BrandVariant = keyof typeof brandPaths;
const svgNamespace = "http://www.w3.org/2000/svg";

function artworkFor(theme: string | undefined, variant: BrandVariant) {
  if (theme === undefined || theme === "standard") return standardBrandPaths[variant];
  if (Object.hasOwn(themeBrandPaths, theme)) {
    return themeBrandPaths[theme as keyof typeof themeBrandPaths][variant];
  }
  return brandPaths[variant];
}

function gradientId(): string {
  // The content script can also run on pages without a secure context.
  return `tc-brand-${crypto.getRandomValues(new Uint32Array(4)).join("-")}`;
}

/** Build a local outline logo for DOM and Shadow DOM surfaces. */
export function createBrandLogo(variant: BrandVariant = "wordmark", themeTarget: HTMLElement = document.documentElement): SVGSVGElement {
  const id = gradientId();
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("class", `brand-logo brand-logo--${variant}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "TC Jukebox");
  svg.setAttribute("focusable", "false");
  const defs = document.createElementNS(svgNamespace, "defs");
  const gradient = document.createElementNS(svgNamespace, "linearGradient");
  gradient.id = id;
  gradient.setAttribute("x1", "0%");
  gradient.setAttribute("y1", "0%");
  gradient.setAttribute("x2", "100%");
  gradient.setAttribute("y2", "0%");
  for (const [offset, className] of [["0%", "brand-logo-start"], ["100%", "brand-logo-end"]]) {
    const stop = document.createElementNS(svgNamespace, "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("class", className);
    gradient.append(stop);
  }
  defs.append(gradient);
  const path = document.createElementNS(svgNamespace, "path");
  path.setAttribute("fill", `url(#${id})`);
  svg.append(defs, path);
  const update = () => {
    const artwork = artworkFor(themeTarget.dataset.theme, variant);
    svg.setAttribute("viewBox", artwork.viewBox);
    path.setAttribute("d", artwork.path);
  };
  update();
  // These DOM logos share the panel/overlay lifetime with the theme root.
  themeTarget.addEventListener("themechange", update);
  return svg;
}

export function BrandLogo({ variant = "wordmark" }: { variant?: BrandVariant }) {
  const [id] = useState(gradientId);
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  useLayoutEffect(() => {
    const target = document.documentElement;
    const update = () => setTheme(target.dataset.theme);
    update();
    target.addEventListener("themechange", update);
    return () => target.removeEventListener("themechange", update);
  }, []);
  const artwork = artworkFor(theme, variant);
  return <svg class={`brand-logo brand-logo--${variant}`} viewBox={artwork.viewBox}
    role="img" aria-label="TC Jukebox" focusable="false">
    <defs>
      <linearGradient id={id} x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" class="brand-logo-start" />
        <stop offset="100%" class="brand-logo-end" />
      </linearGradient>
    </defs>
    <path d={artwork.path} fill={`url(#${id})`} />
  </svg>;
}
