import type { IconNode } from "lucide";
import { h } from "preact";

const svgNamespace = "http://www.w3.org/2000/svg";

interface IconOptions {
  filled?: boolean;
  className?: string;
}

function iconAttributes({ filled, className }: IconOptions) {
  return {
    class: className ? `ui-icon ${className}` : "ui-icon",
    viewBox: "0 0 24 24",
    fill: filled ? "currentColor" : "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  } as const;
}

export function createIcon(icon: IconNode, options: IconOptions = {}): SVGSVGElement {
  const svg = document.createElementNS(svgNamespace, "svg");
  for (const [name, value] of Object.entries(iconAttributes(options))) svg.setAttribute(name, value);
  for (const [tag, attributes] of icon) {
    const element = document.createElementNS(svgNamespace, tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (value !== undefined) element.setAttribute(name, String(value));
    }
    svg.append(element);
  }
  return svg;
}

export function Icon({ icon, ...options }: IconOptions & { icon: IconNode }) {
  return h("svg", iconAttributes(options), icon.map(([tag, attributes]) => h(tag, attributes)));
}
