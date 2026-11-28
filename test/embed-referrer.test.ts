import { describe, expect, it } from "vitest";
import { embedReferrerRule } from "../src/background/embed-referrer";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const rule = embedReferrerRule(extensionId);

describe("embed Referer rule", () => {
  it("uses the application's public URL and only its own extension initiator", () => {
    expect(rule.action).toEqual({
      type: "modifyHeaders",
      requestHeaders: [{ header: "Referer", operation: "set", value: "https://github.com/tik-choco/tc-jukebox" }],
    });
    expect(rule.condition.initiatorDomains).toEqual([extensionId]);
    expect(rule.condition.resourceTypes).toEqual(["sub_frame"]);
  });

  it.each([
    ["https://www.youtube-nocookie.com/embed/dummyVid001?playsinline=1", true],
    ["https://www.youtube.com/embed/dummyVid001", true],
    ["https://www.youtube.com/watch?v=dummyVid001", false],
    ["https://www.youtube-nocookie.com/youtubei/v1/player", false],
    ["https://www.youtube.com.example.org/embed/dummyVid001", false],
    ["https://example.org/?url=https://www.youtube.com/embed/dummyVid001", false],
    ["https://www.youtube.com/EMBED/dummyVid001", false],
    ["http://www.youtube.com/embed/dummyVid001", false],
  ])("scopes %s (%s)", (url, expected) => {
    expect(rule.condition.isUrlFilterCaseSensitive).toBe(true);
    expect(new RegExp(rule.condition.regexFilter!).test(url)).toBe(expected);
  });
});
