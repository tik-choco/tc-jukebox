# Chrome 应用商店上架信息（简体中文）

最后更新：2026年12月4日

本文是 [LISTING.md](LISTING.md) 中 Developer Dashboard 填写内容的简体中文版本。日文上架信息、实现或[隐私政策](../../PRIVACY.md)变更时，请同步更新本文。

## 单一用途

通过点对点连接与音乐品味相近的用户交换曲库信息，发现新音乐，并使用 YouTube 官方播放器播放。

曲库整理、歌词、与播放联动的视觉效果，以及可选的音乐创作、试听和同步，都属于同一音乐体验。你创作的音乐可以当场试听；如果你选择逐首公开，GLOBAL 的参与者就能发现并试听这首曲目。好友分享、播放列表、歌词和随音乐变化的可视化效果，也都服务于发现和收听音乐的体验。

## 说明

**简短说明**

通过点对点推荐发现新音乐，整理曲库和播放列表，并使用 YouTube 官方播放器收听。

**详细说明**

TC Jukebox 是一款用于发现、整理音乐并通过 YouTube 官方播放器收听的扩展。

- 根据音乐品味相近的用户分享的曲目发现新歌。初次设置时，可以选择不参与、仅接收推荐或匿名分享。
- 通过网址添加曲目，并用曲库和播放列表整理音乐。经你同意后，扩展可自动导入你在受支持的音乐网站上收听的曲目。
- 在 YouTube 标签页或侧边栏收听，并用迷你播放器控制播放。在控制面板中查看播放队列和相似曲目，也可以选择开启同步歌词。
- 邀请并批准好友后，可通过加密连接向他们分享所选曲目的信息。

你可以随时更改分享和自动导入设置。

## 隐私政策网址

https://github.com/tik-choco/tc-jukebox/blob/main/PRIVACY.md

隐私政策提供日文、英文和简体中文版本。

## 权限说明

### permissions

| 权限 | 理由 |
|---|---|
| `storage` | 在设备上保存曲库、评分、播放列表、设置和同意记录。 |
| `offscreen` | 维持基于 WebRTC 的分享与同步，并播放创作的曲目和试听音频。用户删除数据时也用于清除存储。 |
| `alarms` | 定期恢复曲目信息补全和点对点重新连接，并在睡眠定时器到期时暂停播放。 |
| `idle` | 设备恢复活动状态时重新连接推荐网络（仅在用户开启推荐时）。 |
| `sidePanel` | 在侧边栏中显示并播放 YouTube 官方嵌入式播放器。 |
| `declarativeNetRequestWithHostAccess` | 仅为扩展打开的侧边栏 YouTube 嵌入内容添加 Referer（本项目网址）。否则嵌入播放会因错误 153 而无法播放。规则仅限于由扩展发起的嵌入子框架请求。 |
| `activeTab` | 打开工具栏菜单时，读取当前标签页的网站名称，以切换“在此网站显示迷你播放器”。 |

### host_permissions

| 主机 | 理由 |
|---|---|
| `https://www.youtube.com/*` | 控制用于播放的 YouTube 标签页，并显示迷你播放器。 |
| `https://www.youtube-nocookie.com/*` | 用于为侧边栏 YouTube 嵌入内容添加 Referer 的 declarativeNetRequest 规则。不会在嵌入内容中运行内容脚本，也不会获取其音频。 |
| `https://itunes.apple.com/*` | 补全所添加曲目的正式曲名、时长和流派（iTunes Search API）。 |
| `https://musicbrainz.org/*` | 补全所添加曲目的艺人标签。 |
| `https://music.youtube.com/*` | 显示和导入 YouTube Music 上正在播放的曲目（自动导入仅在同意后进行）。 |
| `https://music.apple.com/*` | 显示和导入 Apple Music 上正在播放的曲目（自动导入仅在同意后进行）。 |
| `https://soundcloud.com/*` | 显示和导入 SoundCloud 上正在播放的曲目（自动导入仅在同意后进行）。 |
| `https://music.amazon.co.jp/*` | 显示和导入 Amazon Music 上正在播放的曲目（自动导入仅在同意后进行）。 |
| `https://music.amazon.com/*` | 显示和导入 Amazon Music 上正在播放的曲目（自动导入仅在同意后进行）。 |
| `https://data.tik-choco.com/*` | 获取用于寻找点对点连接对象的 Nostr 中继列表（relays.json）。 |
| `http://localhost/*` | 检测并通过 HTTP 连接用户指定的本地音乐创作或标签服务。 |
| `http://127.0.0.1/*` | 检测并通过 HTTP 连接用户以回环 IP 指定的本地音乐服务。 |

### optional_host_permissions

| 主机 | 理由 |
|---|---|
| `https://lrclib.net/*` | 用户开启歌词时请求，用于获取当前曲目的歌词。 |
| `https://*/*` | 用于音乐创作和标签的 HTTPS API 主机由用户指定，无法预先确定。浏览器只会请求用户设置的具体主机，用于获取模型列表和音乐功能请求。 |

### 仅在启用 Spotify 连接的构建中使用的权限（不包含在首次提交的版本中）

只有使用 `TCJB_SPOTIFY=on` 构建时，这些条目才会出现在清单中。首次提交的无 Spotify 连接构建不包含它们，因此不列入上面的表格，也不在 Dashboard 中填写。

| 权限 / 主机 | 理由 |
|---|---|
| `identity` | 为可选的 Spotify 连接打开 OAuth（PKCE）登录页面（`chrome.identity.launchWebAuthFlow`）。 |
| `https://api.spotify.com/*` | 登录 Spotify 后，获取账户显示名称和常听曲目，并在导入 Spotify 曲目、专辑或播放列表链接时获取曲目信息。 |
| `https://accounts.spotify.com/*` | 为可选的 Spotify 连接获取和刷新令牌。 |
| `https://open.spotify.com/*` | 显示和导入 Spotify 上正在播放的曲目（自动导入仅在同意后进行），并识别可通过迷你播放器导入的曲目、专辑和播放列表页面。 |

## 远程代码

不使用。所有可执行代码和 WebAssembly 均随扩展打包。

## 审核说明

- 此版本不包含 Spotify 连接。审核人员无需任何外部账户即可测试主要功能。
- 在“开始使用”中，GLOBAL 选择“关闭”，并保持自动导入关闭。在曲库中手动添加一个公开的 YouTube 音乐视频网址并播放。可以测试播放和暂停、迷你播放器和侧边栏的操作，以及创建播放列表并添加曲目。如需测试设备之间的推荐，请切换为“仅接收”。在收到候选曲目之前，推荐页面会显示原因和下一步操作。
- 在用户于“开始使用”或设置中选择之前，不会进行任何分享、自动导入，也不会向音乐创作或标签服务发送数据。
- 歌词仅在另行同意后启用，浏览器只会请求 LRCLIB 的权限。
- 没有中央服务器。点对点连接的对象是其他用户的浏览器。
