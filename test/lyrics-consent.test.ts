// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { setLyricsEnabled } from "../src/shared/lyrics-consent";
import { LYRICS_ORIGIN } from "../src/shared/lyrics-types";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });
function fixture(granted: boolean) {
  const request = vi.fn(async () => granted);
  const sendMessage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("chrome", { permissions: { request }, runtime: { sendMessage } });
  return { request, sendMessage };
}
it.each([true, false])("confirms the complete disclosure and enables only with permission %s", async granted => {
  const f = fixture(granted);
  const result = setLyricsEnabled(true);
  const dialog = document.querySelector("dialog")!;
  for (const text of ["LRCLIB (lrclib.net)", "曲名・アーティスト名・アルバム名・長さ", "歌詞を表示するため",
    "ライブラリ・好み・再生履歴・名前・DID"]) expect(dialog.textContent).toContain(text);
  expect(f.request).not.toHaveBeenCalled();
  const confirm = dialog.querySelectorAll<HTMLButtonElement>("button")[1];
  confirm.click();
  // The request starts directly inside the confirmation's click handler.
  expect(f.request).toHaveBeenCalledWith({ origins: [LYRICS_ORIGIN] });
  expect(await result).toBe(granted);
  if (granted) expect(f.sendMessage).toHaveBeenCalledWith({ target: "background", type: "lyrics-consent", enabled: true, confirmed: true });
  else expect(f.sendMessage).not.toHaveBeenCalled();
});
it("does not request permission after cancel and disables without a new dialog", async () => {
  const f = fixture(true);
  const enabling = setLyricsEnabled(true);
  document.querySelector<HTMLButtonElement>("dialog button")!.click();
  expect(await enabling).toBe(false);
  expect(f.request).not.toHaveBeenCalled();
  expect(await setLyricsEnabled(false)).toBe(true);
  expect(document.querySelector("dialog")).toBeNull();
  expect(f.sendMessage).toHaveBeenCalledWith({ target: "background", type: "lyrics-consent", enabled: false });
});
