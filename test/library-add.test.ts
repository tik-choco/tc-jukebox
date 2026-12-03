import { expect, it } from "vitest";
import { classifyLibraryUrl } from "../src/shared/library-add";

const videoId = "dQw4w9WgXcQ";
const spotifyId = "0123456789012345678901";

it.each([
  ["", "empty"],
  ["  \n", "empty"],
  ["a song title", "invalidUrl"],
  ["spotify:track:" + spotifyId, "invalidUrl"],
  ["https://example.com/song", "unsupportedSite"],
  ["https://youtube.com.example.com/watch?v=" + videoId, "unsupportedSite"],
  ["https://www.youtube.com/@artist", "youtubeVideo"],
  ["https://www.youtube.com/results?search_query=song", "youtubeVideo"],
  ["https://www.youtube.com/shorts", "youtubeVideo"],
  ["https://www.youtube.com/watch?v=wrong", "youtubeVideo"],
  ["https://open.spotify.com/artist/" + spotifyId, "spotifyType"],
  ["https://open.spotify.com/intl-ja/show/" + spotifyId, "spotifyType"],
  ["https://open.spotify.com/episode/" + spotifyId, "spotifyType"],
  ["https://open.spotify.com/track/", "spotifyType"],
])("classifies %j as %s", (input, error) => {
  expect(classifyLibraryUrl(input)).toEqual({ kind: "error", error });
});

it.each([
  `https://www.youtube.com/watch?v=${videoId}&list=playlist`,
  `https://youtu.be/${videoId}?si=sharing`,
  `https://www.youtube.com/shorts/${videoId}`,
  `https://www.youtube.com/embed/${videoId}`,
  `https://www.youtube-nocookie.com/embed/${videoId}`,
])("accepts YouTube video links such as %s", url => {
  expect(classifyLibraryUrl(`  ${url}  `)).toEqual({ kind: "youtube", url, id: videoId });
});

it.each([
  `https://open.spotify.com/track/${spotifyId}`,
  `https://open.spotify.com/intl-ja/album/${spotifyId}?si=sharing`,
  `https://open.spotify.com/playlist/${spotifyId}`,
])("accepts Spotify music links such as %s", url => {
  expect(classifyLibraryUrl(url)).toEqual({ kind: "spotify", url });
});
