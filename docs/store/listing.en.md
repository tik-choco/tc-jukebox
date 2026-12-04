# Chrome Web Store listing (English)

Last updated: December 4, 2026

This is the English version of the Developer Dashboard input in [LISTING.md](LISTING.md). When the Japanese listing, the implementation, or the [privacy policy](../../PRIVACY.md) changes, update this file too.

## Single purpose

Discover new music by exchanging music-library information with people who have similar taste over peer-to-peer connections, and play it with the official YouTube player.

Library organization, lyrics, playback-synced visuals, and optional music creation with previews and sync are part of the same music experience. Music you create can be previewed right away. If you choose to publish a track, GLOBAL participants can discover and preview it. Friend sharing, playlists, lyrics, and the audio visualizer also support finding and listening to music.

## Description

**Short description**

Discover music through peer recommendations, organize playlists, and listen with the official YouTube player.

**Detailed description**

TC Jukebox helps you discover and organize music and listen with the official YouTube player.

- Find recommendations from tracks shared by people with similar tastes. During setup, choose whether to stay disconnected, receive recommendations only, or share anonymously.
- Add tracks by URL and organize them in your library and playlists. You can opt in to automatically importing tracks you listen to on supported music sites.
- Listen in a YouTube tab or the side panel, and control playback with the mini player. See your queue and similar tracks in the dashboard. Turn on synced lyrics if you want them.
- Invite and approve friends to share selected track information with them over encrypted connections.

You can change your sharing and auto-import preferences at any time.

## Privacy policy URL

https://github.com/tik-choco/tc-jukebox/blob/main/PRIVACY.md

The policy is available in Japanese, English, and Simplified Chinese.

## Permission justification

### permissions

| Permission | Justification |
|---|---|
| `storage` | Stores the library, ratings, playlists, settings, and consent records on the device. |
| `offscreen` | Keeps WebRTC sharing and sync running, and plays created tracks and preview audio. Also used to clear storage when the user deletes their data. |
| `identity` | Opens the OAuth (PKCE) sign-in page for the optional Spotify connection (`chrome.identity.launchWebAuthFlow`). |
| `alarms` | Periodically resumes metadata enrichment and peer-to-peer reconnection, and pauses playback when the sleep timer ends. |
| `idle` | Reconnects to the recommendation network when the device becomes active again, only if the user has turned recommendations on. |
| `sidePanel` | Shows and plays the official embedded YouTube player in the side panel. |
| `declarativeNetRequestWithHostAccess` | Adds a Referer (the project URL) only to the YouTube embed in the side panel that the extension opens. Without it, the embed fails with error 153. The rule is limited to embed subframe requests that originate from the extension. |
| `activeTab` | When the toolbar menu is opened, reads the current tab's site name to toggle "Show the mini player on this site". |

### host_permissions

| Host | Justification |
|---|---|
| `https://www.youtube.com/*` | Controls the YouTube tab used for playback and shows the mini player. |
| `https://www.youtube-nocookie.com/*` | Used by the declarativeNetRequest rule that adds a Referer to the side panel YouTube embed, and for on-device analysis of embedded audio inside the extension. |
| `https://api.spotify.com/*` | After Spotify sign-in, fetches the account display name, top tracks, and track details for imported Spotify track, album, and playlist URLs. |
| `https://accounts.spotify.com/*` | Obtains and refreshes tokens for the optional Spotify connection. |
| `https://itunes.apple.com/*` | Fills in the official title, artwork, duration, and genre of added tracks (iTunes Search API). |
| `https://musicbrainz.org/*` | Fills in artist tags for added tracks. |
| `https://open.spotify.com/*` | Shows and imports the track playing on Spotify (auto-import only with consent) and identifies track, album, and playlist pages for mini-player imports. |
| `https://music.youtube.com/*` | Shows and imports the track playing on YouTube Music (auto-import only with consent). |
| `https://music.apple.com/*` | Shows and imports the track playing on Apple Music (auto-import only with consent). |
| `https://soundcloud.com/*` | Shows and imports the track playing on SoundCloud (auto-import only with consent). |
| `https://music.amazon.co.jp/*` | Shows and imports the track playing on Amazon Music (auto-import only with consent). |
| `https://music.amazon.com/*` | Shows and imports the track playing on Amazon Music (auto-import only with consent). |
| `https://data.tik-choco.com/*` | Fetches the list of Nostr relays (relays.json) used to find peer-to-peer connections. |
| `http://localhost/*` | Detects and connects over HTTP to a local music creation or tagging service the user specifies. |
| `http://127.0.0.1/*` | Detects and connects over HTTP to a local music service the user specifies by loopback IP. |

### optional_host_permissions

| Host | Justification |
|---|---|
| `https://lrclib.net/*` | Requested when the user turns on lyrics, to fetch lyrics for the current track. |
| `https://*/*` | The HTTPS API hosts for music creation and tagging are chosen by the user and can't be known in advance. The browser is asked only for the specific host the user configures, which is used for listing models and for music feature requests. |

## Remote code

Not used. All executable code and WebAssembly are bundled with the extension.

## Reviewer notes

- The Spotify connection is optional and only available to users registered with the Spotify app's Development Mode. Reviewers can test the main features without signing in to Spotify.
- In "Getting started", choose "Off" for GLOBAL and leave auto-import off. In the library, manually add the URL of a public YouTube music video and play it. You can test play and pause, the mini player and side panel controls, and creating a playlist and adding tracks to it. To try recommendations between devices, switch to "Receive only". Until candidates arrive, the recommendations screen explains why and what to do next.
- Nothing is shared, auto-imported, or sent to music creation or tagging services until the user opts in during "Getting started" or in settings.
- Lyrics are enabled only with separate consent, and the browser is asked only for the LRCLIB permission.
- There is no central server. Peer-to-peer connections are with other users' browsers.
