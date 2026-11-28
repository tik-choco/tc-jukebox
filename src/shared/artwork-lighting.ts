import { sanitizeArtwork } from "../core/protocol";

export function createArtworkLighting(host: HTMLElement) {
  const layer = host.ownerDocument.createElement("div");
  layer.className = "artwork-lighting";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  const images = host.ownerDocument.createElement("div");
  images.className = "artwork-lighting-images";
  layer.append(images);
  host.classList.add("artwork-lit");
  host.prepend(layer);

  let artwork: string | undefined;
  let current: HTMLImageElement | undefined;
  let pending: HTMLImageElement | undefined;
  let fading: HTMLImageElement | undefined;

  function clear() {
    layer.hidden = true;
    images.replaceChildren();
    current = pending = fading = undefined;
  }

  return (value: string | null | undefined) => {
    const url = sanitizeArtwork(value);
    if (url === artwork) return;
    artwork = url;
    if (!url) {
      clear();
      return;
    }

    pending?.remove();
    fading?.remove();
    fading = undefined;
    if (current?.getAttribute("src") === url) {
      pending = undefined;
      return;
    }

    const image = host.ownerDocument.createElement("img");
    image.className = "artwork-lighting-image";
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("load", () => {
      if (image !== pending) return;
      if (current) {
        const outgoing = current;
        fading = outgoing;
        outgoing.addEventListener("transitionend", () => {
          outgoing.remove();
          if (fading === outgoing) fading = undefined;
        }, { once: true });
        outgoing.classList.remove("artwork-lighting-current");
      }
      current = image;
      pending = undefined;
      image.classList.add("artwork-lighting-current");
      layer.hidden = false;
    }, { once: true });
    image.addEventListener("error", () => {
      if (image === pending) clear();
    }, { once: true });
    pending = image;
    images.append(image);
    image.src = url;
  };
}
