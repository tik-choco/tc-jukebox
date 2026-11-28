// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createArtworkLighting } from "../src/shared/artwork-lighting";

const cover = "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg";
const nextCover = "https://i.ytimg.com/vi/dummyVid002/hqdefault.jpg";

function fixture() {
  const host = document.createElement("section");
  const setArtwork = createArtworkLighting(host);
  return {
    setArtwork,
    layer: host.querySelector<HTMLElement>(".artwork-lighting")!,
    images: () => [...host.querySelectorAll("img")],
  };
}

describe("アートワークの環境光", () => {
  it("アートワークが読み込まれたときだけ表示し、曲が無くなればすぐに消す", () => {
    const { setArtwork, layer, images } = fixture();
    expect(layer.hidden).toBe(true);
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    setArtwork(cover);
    expect(layer.hidden).toBe(true);
    const [image] = images();
    expect(image.getAttribute("src")).toBe(cover);
    expect(image.referrerPolicy).toBe("no-referrer");
    image.dispatchEvent(new Event("load"));
    expect(layer.hidden).toBe(false);
    setArtwork(undefined);
    expect(layer.hidden).toBe(true);
    expect(images()).toEqual([]);
  });

  it.each(["https://i.ytimg.com.invalid/cover.jpg", "http://i.ytimg.com/cover.jpg", "data:image/png;base64,AAAA"])(
    "未検証の画像 %s を設定しない", (url) => {
      const { setArtwork, layer, images } = fixture();
      setArtwork(url);
      expect(layer.hidden).toBe(true);
      expect(images()).toEqual([]);
    },
  );

  it("画像の切り替えは読み込んでからフェードし、同じ URL では更新しない", () => {
    const { setArtwork, images } = fixture();
    setArtwork(cover);
    const [first] = images();
    first.dispatchEvent(new Event("load"));
    setArtwork(cover);
    expect(images()).toEqual([first]);

    setArtwork(nextCover);
    const [, next] = images();
    expect(first.classList.contains("artwork-lighting-current")).toBe(true);
    expect(next.classList.contains("artwork-lighting-current")).toBe(false);
    next.dispatchEvent(new Event("load"));
    expect(first.classList.contains("artwork-lighting-current")).toBe(false);
    expect(next.classList.contains("artwork-lighting-current")).toBe(true);
    first.dispatchEvent(new Event("transitionend"));
    expect(images()).toEqual([next]);
  });

  it("古い読み込みを無視し、画像エラーで光を消す", () => {
    const { setArtwork, layer, images } = fixture();
    setArtwork(cover);
    const [old] = images();
    setArtwork(nextCover);
    old.dispatchEvent(new Event("load"));
    expect(layer.hidden).toBe(true);
    images()[0].dispatchEvent(new Event("error"));
    expect(layer.hidden).toBe(true);
    expect(images()).toEqual([]);
  });
});

describe("アクセシビリティ設定での取得の抑止", () => {
  it("透明度の低減・高コントラスト・強制カラーのときは画像を取得せず、解除されたら読み込む", () => {
    let listener: (() => void) | undefined;
    const query = { matches: true, addEventListener: (_: string, fn: () => void) => { listener = fn; } };
    const original = window.matchMedia;
    window.matchMedia = (() => query) as unknown as typeof window.matchMedia;
    try {
      const host = document.createElement("section");
      const setArtwork = createArtworkLighting(host);
      setArtwork(cover);
      expect(host.querySelectorAll("img")).toHaveLength(0);
      query.matches = false;
      listener?.();
      expect(host.querySelector("img")?.getAttribute("src")).toBe(cover);
    } finally {
      window.matchMedia = original;
    }
  });
});
