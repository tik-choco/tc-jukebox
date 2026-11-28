import assert from "node:assert/strict";
import { until } from "./ui-cdp.mjs";

export async function captureLyricsFixtures({ run, capture, screenSize, sessionId, scheme, surface }) {
  const evaluate = expression => run(sessionId, expression);
  const current = "document.querySelector('.lyrics-content .lyric-line[aria-current=true]')";
  if (surface === "panel") {
    await evaluate("[...document.querySelectorAll('summary')].find(summary => summary.textContent.trim() === '歌詞').click()");
  } else {
    await evaluate("document.querySelector('.dashboard-player-bar button[aria-label=\"再生中の画面を開く\"]').click()");
    await until(() => evaluate("!!document.querySelector('.now-playing')"), "Now Playing opened from the artwork");
    assert.equal(await evaluate("!!document.querySelector('.dashboard-player-bar')"), false, "Now Playing must have one set of transport controls");
    await until(() => evaluate("document.querySelector('.now-playing')?.textContent.includes('表示用の次の曲')"), "upcoming track");
    await until(() => evaluate("document.querySelector('.now-playing-art img')?.naturalWidth > 0"), "Now Playing artwork");
  }
  await until(() => evaluate(`${current}?.textContent.endsWith('二行目')`), `${surface} synced lyrics`);
  assert.equal(await evaluate("document.querySelector('.lyrics-attribution')?.textContent"), "歌詞: LRCLIB");
  await evaluate("document.querySelectorAll('.lyrics-content .lyric-line')[2].click()");
  await until(() => evaluate("fixtureCommand?.cmd === 'seek' && fixtureCommand.value === 120"), `${surface} lyric line seek`);
  await capture(sessionId, surface === "panel" ? "panel-lyrics" : "dashboard-now-playing", scheme);
  if (surface === "panel") return;

  await screenSize(sessionId, 320, 900);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "Now Playing overflows at 320px");
  await capture(sessionId, "dashboard-now-playing-compact", scheme);
  await evaluate("fixtureLyrics = { status: 'ready', lyrics: { plainLyrics: '同期なしのダミー歌詞' } }; fixtureChangeTrack('yt:dummyVid004')");
  await until(() => evaluate("document.querySelector('.lyrics-plain')?.textContent === '同期なしのダミー歌詞' && !document.querySelector('.lyric-line')"), "plain lyrics");
  await capture(sessionId, "dashboard-now-playing-plain-lyrics", scheme);
  await evaluate("fixtureLyrics = { status: 'not-found' }; fixtureChangeTrack('yt:dummyVid005')");
  await until(() => evaluate("document.querySelector('.lyrics-plain')?.textContent === '歌詞が見つかりません'"), "missing lyrics");
  await capture(sessionId, "dashboard-now-playing-no-lyrics", scheme);
  await screenSize(sessionId, 1280, 900);
  await evaluate("[...document.querySelectorAll('nav button')].find(button => button.textContent === 'ホーム').click()");
  await until(() => evaluate("!!document.querySelector('.dashboard-player-bar')"), "player bar restored after Now Playing");
}
