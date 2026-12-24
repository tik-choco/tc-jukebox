[日本語](README.md) | English | [简体中文](README.zh-CN.md)

# TC Jukebox

TC Jukebox is a Manifest V3 extension for Chromium-based browsers such as Chrome, Edge, and Brave. It uses mistseed to manage mistlib's WebRTC connections and anonymously exchanges shared tracks with peers who have similar tastes. It recommends tracks based on overlapping tastes and likes, and plays them in YouTube's official embedded player or on YouTube watch pages.

## Try without building

Use Chrome 120 or later, Edge 120 or later, or Brave based on Chromium 120 or later. You do not need Node.js or just.

1. Open [Releases](https://github.com/tik-choco/tc-jukebox/releases), download `tc-jukebox-<version>.zip` from the pre-release's **Assets**, and extract it.
2. Open `chrome://extensions` in Chrome, `edge://extensions` in Edge, or `brave://extensions` in Brave.
3. Turn on **Developer mode** and select **Load unpacked**.
4. Select the extracted folder containing `manifest.json`. TC Jukebox opens its Getting started screen on first install.

### 30-second first-play checklist

1. Open **Getting started**. If the dashboard didn’t open or you closed it, return to the browser’s extensions page and select **Details** → **Extension options** for **TC Jukebox**.
2. Choose **Off** for GLOBAL, leave **Automatically import tracks you listen to** switched off, and select **Get started**.
3. On **Home**, paste a YouTube song link into **YouTube URL** (**YouTube / Spotify URL** in builds with the Spotify connection) and select **Add and Play**. No account is needed.

**Optional Spotify setup.** The Chrome Web Store version does not include the Spotify connection. To connect a Spotify account in the ZIP version, build it with `TCJB_SPOTIFY=on` and configure your own Spotify app. Spotify announced on 2026-12-08 that Development Mode is now the **Personal** tier (up to 5 users per app; formerly Development Mode) and Extended Quota Mode is now the **Business** tier (formerly Extended Quota Mode; KYB business verification required, and pending applications must reapply). The updated developer terms apply to existing developers from 2027-01-07. Without the Spotify connection, Spotify URLs are treated as an unsupported site and the Spotify section is hidden from the Integrations tab.

### Recover from ZIP installation errors

- If **Load unpacked** fails, extract the ZIP and try again. Open the extracted folder in your file manager and select the folder where `manifest.json` is directly inside. If you only see another folder, open it and check there.

The core features work without creating an account or registering an app in the Spotify Developer Dashboard. Track information is filled in automatically using the Apple iTunes Search API and MusicBrainz.

- GLOBAL is the recommendation room `tc-jukebox`. Users join it by choosing 「受け取るだけ」 (Receive only) or 「匿名で共有」 (Share anonymously) in 「はじめに」 (Getting started). Choosing **Off** disables GLOBAL recommendations. The signaling namespace is shared with the tik-choco apps.
- The extension builds a 256-dimensional vector from tags and reduces it to three coordinates (energy, mood, and sound) to use as the position in mistlib. Peers close to each other in this space are 「近くのピア」 (Nearby peers).
- See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details on the design and recommendation algorithm.

## Privacy

### Consent and site access

There is no default GLOBAL choice in 「はじめに」 (Getting started). You must make a choice before getting started. In settings and the pop-up, you can switch between 「使わない」 (Do not participate), 「受け取るだけ」 (Receive only), and 「匿名で共有」 (Share anonymously). Turning off sharing stops the extension from sending hello messages and shared lists. Choosing to opt out disconnects you from GLOBAL. Even when sharing anonymously, others may infer personal traits from your music taste. Your WebRTC peers can see your IP address. Authenticated friends can identify your anonymous profile by matching connection IDs.

The mini player appears on YouTube, Spotify, YouTube Music, Apple Music, SoundCloud, and Amazon Music. Playback controls are available from the toolbar menu on other sites.

If you enable auto-import, the extension reads the current track title, artist, album, and playback state from Media Session on supported music sites. After you listen to a track for a total of 30 seconds, it adds the track to your local library. It neither collects nor sends the page URL or contents. After adding a track, it sends the title and artist to iTunes and MusicBrainz to fill in track information. Manually added tracks use the same process.

Just before you enable AI, you review the room ID or URL, the model, the data to be sent (track titles, artists, existing tags, video titles and channel names, and mix display names and top tags), and the purpose. You review these details again if the destination changes. You can view and delete the API key in settings. It is stored unencrypted in this browser profile. [Privacy policy](https://github.com/tik-choco/tc-jukebox/blob/develop/PRIVACY.md)

## Try the development build

Building requires Node.js 22 or later. Running the extension requires version 120 or later of a Chromium-based browser such as Chrome, Edge, or Brave. Use `just install` to build the development version and open the browser's extensions page. To install just on Windows, run `winget install Casey.Just` or `scoop install just`. On macOS, run `brew install just`. The Windows just recipes use the built-in Windows PowerShell (`powershell.exe`).

Clone the `develop` branch and change to the repository directory.

```sh
git clone --branch develop https://github.com/tik-choco/tc-jukebox.git
cd tc-jukebox
```

Run the command for your browser.

```powershell
just install       # Chrome
just install edge  # Edge
just install brave # Brave
```

For the first installation, turn on Developer mode on the extensions page that opens, click **Load unpacked**, and paste the copied **absolute path to dist-dev**. If your environment cannot copy to the clipboard, use the displayed path. For subsequent updates, run the same install command to reload the extension automatically. While `just watch` is running, each change triggers a rebuild and refresh of the development version.

The development version is named **TC Jukebox (Dev)**. The development public key stored in the repository keeps the extension ID fixed. If you publish the extension and are setting up a Spotify integration app, follow [Creating and configuring a Spotify app](docs/RELEASE.md#spotify-アプリの作成と設定) to set the Redirect URI and `TCJB_SPOTIFY_CLIENT_ID`. The environment variable `TCJB_SPOTIFY` switches the Spotify connection: a build with it unset or `off` has no Spotify connection (the YouTube-centric build), and only `TCJB_SPOTIFY=on` includes it. Chrome Web Store and CI builds do not include it. `node scripts/release-check.mjs` shows which kind of build you have. Run `just --list` to see the available commands, or `just check` to run type checking, tests, and the production build.

### Build the production version

To build the production version, run the following commands in PowerShell.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

Enable Developer mode at `chrome://extensions` in Chrome, `edge://extensions` in Edge, or `brave://extensions` in Brave. Click **Load unpacked** and select **dist**. After updating, reload the extension and any web pages that were already open.

Run `npm.cmd run typecheck` for type checking and `npm.cmd run watch:dev` to watch and rebuild the development version. The bundled licenses are in `dist/mistlib-LICENSE`, `dist/mistai-LICENSE`, and `dist/mistseed-LICENSE`. mistai and mistseed are licensed under MPL-2.0.

### Using Brave

`just install brave` looks for Brave in Program Files or LocalAppData on Windows, in `/Applications/Brave Browser.app` on macOS, or as `brave-browser` or `brave` on the Linux PATH, then opens `brave://extensions`. If the page does not open automatically, enter `brave://extensions` in Brave's address bar.

- If embedded YouTube playback fails, try 「裏の YouTube タブ (ミニプレーヤーから操作)」 (Background YouTube tab, controlled from the mini player) under 「再生のしかた」 (Playback method). If playback also fails on the watch page, open Brave Shields from the address bar and check the site's script and cookie blocking settings. [Site-specific Brave Shields settings](https://support.brave.app/hc/en-us/articles/360023646212-How-do-I-configure-global-and-site-specific-Shields-settings)
- If P2P connections to GLOBAL or friends fail, check **WebRTC IP handling policy** at `brave://settings/privacy`. Restrictions such as **Disable non-proxied UDP** reduce the available connection routes. Relaxing these settings may make more IP addresses visible to peers. [Brave WebRTC settings](https://support.brave.app/hc/en-us/articles/360017989132-How-do-I-change-my-Privacy-Settings)
- To connect Spotify, register the Redirect URI shown in settings with Spotify. If your local mistl requires origin allowlisting, add the `chrome-extension://<ID>` shown in AI settings to `ai.api_allowed_origins`.

## Usage

When GLOBAL is set to receive only or share anonymously, Home, empty Recommendations and Peers screens, and the popup show when the network is connecting. If the connection fails or stalls, check your network or VPN settings and select **Try again**.

1. On first installation and whenever the consent notice version changes, use 「はじめに」 (Getting started) to choose how to participate in GLOBAL, and whether to auto-import tracks. Until you finish choosing, the extension does not start GLOBAL, friend, AI, or vault communications or auto-import. After giving consent, you can open the dashboard from 「ホーム」 (Home). Click the TC Jukebox toolbar icon to open the menu for playback controls and quick settings. Use 「ダッシュボードを開く」 (Open dashboard) to access the library and other screens. If the dashboard is already open, the extension reuses it.
2. Auto-import is off by default. If you turn it on, the extension adds a track to the library after you listen to it for a total of 30 seconds on a supported music site. For tracks shown in the mini player, use 「＋ 追加」 (Add) to add them manually or 「♡ いいね」 (Like) to add them with a like. Tracks already in the library show 「追加済み」 (Added) and the state of the heart icon. In 「ライブラリ」 (Library), you can add a YouTube URL. Before pasting a Spotify track, album, or playlist URL, sign in to Spotify in Settings → Integrations. You can add optional tags for either source. You can also use 「＋ この曲を追加」 (Add this track) on a YouTube watch page.
3. If you choose 「匿名で共有」 (Share anonymously) for GLOBAL, the extension asks whether to 「すべて共有 (低評価の曲を除く)」 (Share all except disliked tracks) or 「選んで共有 (曲ごとの共有設定を使用)」 (Share selected tracks using per-track settings). Sharing is off by default for new tracks. Even with **Share tracks you add yourself anonymously** on, tracks from a friend's library, GLOBAL recommendations or listen together are not shared when they join your library by playing to the end or a like, and neither are tracks you add from recommendation or friend cards in the dashboard. Each track keeps its 「匿名で共有」 (Share anonymously) setting and is sent only while GLOBAL is set to share anonymously. Spotify-derived tracks (a track with an `sp:` track ID, a Spotify ID, an `sp:` alias key, or the source "Spotify") are never sent to AI tagging, AI name lookup, or the AI-song preference prompt, never published to GLOBAL, and never included in friend library sharing. Adding a YouTube link for the track later does not change this, because the merged track keeps the Spotify title, artist, and tags. Peers receive only the YouTube video ID, and the Spotify ID stays out of the GLOBAL list. The pre-release migration `anonShareV2` resets `shared` for all existing tracks and `settings.shareByDefault` to false, treating settings from earlier migrations and individual choices alike.
4. Check why tracks were recommended in 「おすすめ」 (Recommendations), then select 「おすすめミックスを再生」 (Play recommended mix) to play liked and recommended tracks. When the localized label is shown, it reads **Play recommended mix**. Use 「ピア」 (Peers) and 「好みマップ」 (Taste map) to see similarity and positions in taste space.
5. By default, the mini player in the lower-right corner of a web page acts as a remote control for a background YouTube tab. If there is already a playback tab, the next track plays there too. Otherwise, the extension checks the page playback recognized by the mini player or pop-up and uses the chosen tab if it is on `www.youtube.com`. It prioritizes the page the controls were used from, then active and recent playback. It skips YouTube Music and other sites. If there is no eligible tab, it opens one pinned tab in the background. Under 「再生のしかた」 (Playback method) in the pop-up or dashboard, you can choose 「裏の YouTube タブ (ミニプレーヤーから操作)」 (Background YouTube tab, controlled from the mini player) or 「サイドパネル」 (Side panel). If a side panel is already open, playback uses it.

### Listen together

In **Friends** → **Listen together**, select **Create a room** and share the `tcjb://listen/v1/…` invite link only with people you trust. Anyone with the link (up to 16 guests besides the host) can paste it and select **Join**, or you can directly **Invite** online friends (friend invites expire in about 10 minutes). Guests’ playback queues are replaced with the host’s track and stay synced to the host’s play, pause, seek, and track changes. Tracks with a YouTube track ID can be shared. While a Spotify-derived track is playing, nothing is shared and guests receive no track.

Friends and Listen together connect only when everyone runs a version with signed messages; earlier versions cannot connect, so update on both sides. Saved friends and invite links keep working after the update. Messages are not accepted if the devices’ clocks differ by more than 2 minutes.

- Guests can still adjust volume and likes locally, and can control shared playback only when the host enables **Allow participants to control playback** (off by default).
- If the browser blocks autoplay, guests can select **Tap to listen together** to resume from the host’s current position.
- If the host selects **Leave** or disconnects for about 15 seconds or more without selecting **End for everyone**, host control passes to another participant (in rooms of 3 or more, taking over from a disconnected host requires a majority to be connected) with guest controls reset to off.

### Create a playlist from text (AI)

**Create from text** in Playlists sends a description of up to 500 characters and up to 300 library tracks to the AI you chose for the **Playlist from text** task (or your default model), and returns a proposed playlist of 10 to 50 tracks with a name and description. Every time, before anything is sent, a confirmation shows the destination, model, your text, how many of your library tracks are sent and what is not sent. Only your text and each candidate's title, artist and tags are sent; play counts, likes, timestamps, DIDs, display names, URLs and video IDs are not, and play counts and likes are not used to pick candidates. Disliked tracks are excluded, tracks hidden from friends are excluded when sending to an AI Network room, AI songs received from friends are never sent, and your own AI songs are sent without an artist. Returned tracks are matched against your library and anything else is dropped. You can reorder, remove and rename before saving it as a normal playlist. Your text is not saved, and closing the tab stops the request.

### Pick by mood

**Pick by mood** in Playlists offers six presets (Focus, Workout, Chill, Upbeat, Mellow and Acoustic) and shows how many tracks match each. **Play** plays up to 50 matching tracks without saving anything and picks again each time. **Play as radio** starts a radio from your library, recommendations and friends' tracks within the preset's range. **Edit and save** creates a smart playlist with the preset's conditions.

Presets pick tracks by ranges on three axes: energy (calm to intense), mood (dark to bright) and sound (acoustic to electronic). The axes are estimated from genre and mood tags, not from analyzing the audio, and tracks without such tags never match an axis condition. Fewer than 10 matches are marked as few, and with no matches the card tells you whether tags are missing or nothing fits. If tags are scarce, use **Fill in track info** in Library. Smart playlists can also set lower and upper limits from -1 to 1 on each axis.

### Radio

Select **Radio from this track** in Now Playing, **Radio from this track** or **Radio from this artist** in a track menu, or **Radio for you** on Home to keep playing tracks close to the chosen track, artist, or your own taste. Tracks are chosen on your device from existing tags and features, and the radio sends nothing new. Candidates come from your library, recommendations while GLOBAL is set to receive only or share anonymously, and your current friends' libraries. Disliked tracks are skipped. Tracks this radio already played and back-to-back tracks by the same artist are allowed only when there are not enough candidates.

When two or fewer tracks remain after the current one, the radio adds 10 more. You can still edit the queue during radio. Select **Stop radio** in the queue, player bar, toolbar menu, or side panel to return to normal playback; clearing the queue or starting other playback also ends it. When no candidates remain, the radio tells you once and stops. Repeat all is unavailable during radio, and you cannot start radio while following a host in Listen together. Radio state is not included in backups.

Select **Save as station** in Now Playing to save the current radio's starting point (a track, an artist, a preset or your taste) with a name, up to 50 stations. Start, rename or delete them under **Saved stations** on Home. When you use the vault, saved stations (only their names and starting points) are encrypted and backed up, so you can start the same station on another device. Played tracks, the queue and the playback position are not saved.

### Recap

**Recap** in the dashboard shows, by month or year, how many times you listened, how many songs and artists, how many songs you added, and your top songs, artists and tags. Songs are counted per day under the same rule as play counts: songs played to the end, and songs heard on a music site long enough to be imported. Skips are not counted. Songs you remove from your library stay in past recaps.

The record stays only on this device. It is never sent to friends, GLOBAL or AI, and is not included in vault backups, so it does not carry over when you reinstall or move to another device. Only the current and previous calendar year are kept, and you cannot move to periods before recording started or in the future. Turn it off with **Listening history** under Settings → Privacy (on by default); what was already recorded stays. To erase it, use **Clear history** in Recap. Your music library and play counts are not changed.

### Credits

Open **Credits** on a library track to look up its lyricist, composer, arranger, and producer on MusicBrainz. The lookup runs only when you open it or press **Fill in track info**, never in bulk. Only the title and artist are sent; the track length is used locally to pick the right match and is not sent. If nothing is found, the section is hidden. Results share the metadata cache (up to 500 entries, 30 days). Credits are not shown for AI-generated tracks or before you give consent.

### Lyrics translation and reading (AI)

With AI configured, turn on **Lyrics translation and reading** under Settings → Integrations (off by default) to show a **Translate** button above the lyrics. Pressing it shows the destination, model, and the number of lines and characters, and only after you confirm sends the lines of the displayed lyrics to the AI. Each line then shows a reading (hiragana for Japanese, pinyin for Chinese, romanization for Korean) and a translation into your display language. The title, artist and playback position are not sent. Nothing is sent automatically; you press the button for each track. Results are cached on this device for up to 100 tracks and 30 days, and cached tracks are shown without asking again. Translations are not shared or backed up. Erasing data or withdrawing AI consent clears the cache.

### Visualizer

In **Now Playing**, switching to **Visualizer** displays noise sphere, spray, or spectrum visuals with fullscreen, pause, motion, and flash controls. Audio-reactive analysis runs only while playing local audio sources and composed tracks. YouTube audio is never captured or analyzed; during YouTube playback, the visualizer gently animates in sync with playback position.

The visualizer is inspired by [keijiro (Keijiro Takahashi)](https://github.com/keijiro)'s work (Lasp, Reaktion, NoiseShader, KvantSpray, Kino), with audio analysis, rendering code, and shaders implemented independently.

---

The full guide is available in the [Japanese README](README.md).
