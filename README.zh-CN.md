[日本語](README.md) | [English](README.en.md) | 简体中文

# TC Jukebox

TC Jukebox 是一款适用于 Chrome、Edge、Brave 等 Chromium 系浏览器的 Manifest V3 扩展。它通过 mistseed 管理 mistlib 的 WebRTC 连接，与音乐偏好相近的对等用户匿名交换共享曲目。扩展根据相似的音乐偏好和点赞记录推荐曲目，并通过 YouTube 官方嵌入式播放器或观看页面播放。

## 无需构建即可试用

请使用 Chrome 120 或更高版本、Edge 120 或更高版本，或基于 Chromium 120 或更高版本的 Brave。无需安装 Node.js 或 just。

1. 打开 [Releases](https://github.com/tik-choco/tc-jukebox/releases)，从预发布版本的 **Assets** 中下载 `tc-jukebox-<版本>.zip` 并解压。
2. 在地址栏打开 `chrome://extensions`（Edge 使用 `edge://extensions`，Brave 使用 `brave://extensions`）。
3. 开启**开发者模式**，选择**加载已解压的扩展程序**。
4. 选择解压后包含 `manifest.json` 的文件夹。首次安装时，TC Jukebox 会打开入门页面。

### 30 秒首次播放清单

1. 打开 **开始使用** 页面。如果页面没有打开，或你已将其关闭，请返回浏览器的扩展程序列表，找到 **TC Jukebox**，选择 **详细信息** → **扩展程序选项**。
2. 将 GLOBAL 设为 **关闭**，保持 **自动导入听过的歌曲** 关闭，然后点击 **开始**。
3. 在 **首页** 的 **YouTube / Spotify 网址** 输入框中粘贴 YouTube 歌曲链接，然后点击 **添加并播放**。无需账号。

**可选：设置 Spotify**。如需在 ZIP 版中关联 Spotify 账号，请配置自己的 Spotify 应用。

### 解决 ZIP 安装问题

- 如果**加载已解压的扩展程序**时报错，请先解压 ZIP，再重试。在文件管理器中打开解压后的文件夹，选择直接包含 `manifest.json` 的文件夹。如果只看到另一个文件夹，请打开它继续查找。

使用基本功能无需注册账号，也无需在 Spotify Developer Dashboard 注册应用。扩展会通过 Apple iTunes Search API 和 MusicBrainz 自动补全已添加曲目的信息。

- GLOBAL 是房间 ID 为 `tc-jukebox` 的推荐房间。在「はじめに」（入门）中选择「受け取るだけ」（仅接收）或「匿名で共有」（匿名共享）即可加入。选择**关闭**时无法使用 GLOBAL 推荐。信令命名空间与 tik-choco 系列应用共用。
- 扩展根据标签生成 256 维偏好向量，并将其降为三维坐标（能量、情绪、声音），作为在 mistlib 中的位置。在偏好空间中距离较近的对等用户即为「近くのピア」（附近的对等用户）。
- 有关设计和推荐算法的详细信息，请参阅 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 隐私

### 同意选项与网站访问

「はじめに」（入门）中的 GLOBAL 没有默认选项，必须做出选择后才能开始使用。你可以在设置和弹出菜单中切换「使わない」（不参与）、「受け取るだけ」（仅接收）和「匿名で共有」（匿名共享）。停止共享后，扩展会停止发送 hello 消息和共享列表。选择不参与时，扩展会退出 GLOBAL。即使匿名，其他人也可能根据你的音乐偏好推断个人特征。WebRTC 对等用户可以看到你的 IP 地址。已验证的好友可以通过比对连接 ID 识别你的匿名资料。

迷你播放器可在 YouTube、Spotify、YouTube Music、Apple Music、SoundCloud 和 Amazon Music 上显示。在其他网站浏览时，可以通过工具栏菜单控制播放。

启用自动导入后，扩展会从受支持音乐网站的 Media Session 读取正在播放的曲名、艺人、专辑和播放状态。同一首歌累计播放 30 秒后，扩展会将其添加到本机曲库。扩展不会读取或发送页面的 URL 或内容。添加曲目后，扩展会将曲名和艺人发送至 iTunes 和 MusicBrainz以补全信息。手动添加的曲目也使用同样的补全流程。

启用 AI 前，你需要确认房间 ID 或 URL、模型、将要发送的数据（曲名、艺人、现有标签、视频标题与频道名、混音的显示名称与排名靠前的标签），以及发送目的。连接目标变更时需要重新确认。你可以在设置中查看或删除 API 密钥。密钥以未加密的形式存储在当前浏览器的配置文件中。[隐私政策](https://github.com/tik-choco/tc-jukebox/blob/develop/PRIVACY.md)

## 试用开发版

构建需要 Node.js 22 或更高版本。运行扩展需要 Chrome、Edge、Brave 等 Chromium 系浏览器的 120 或更高版本。使用 `just install` 构建开发版并打开浏览器的扩展程序页面。在 Windows 上可通过 `winget install Casey.Just` 或 `scoop install just` 安装 just，在 macOS 上可通过 `brew install just` 安装。Windows 上的 just 配方使用系统自带的 PowerShell（`powershell.exe`）。

克隆 `develop` 分支并进入仓库目录。

```sh
git clone --branch develop https://github.com/tik-choco/tc-jukebox.git
cd tc-jukebox
```

运行与你的浏览器对应的命令。

```powershell
just install       # Chrome
just install edge  # Edge
just install brave # Brave
```

首次安装时，在打开的扩展程序页面启用开发者模式，选择**加载已解压的扩展程序**，然后粘贴已复制的 **dist-dev 的绝对路径**。如果当前环境无法复制到剪贴板，请使用显示的路径。之后可以使用同一安装命令更新，扩展会自动重新加载。运行 `just watch` 时，每次修改都会重新构建并更新开发版。

开发版名称为 **TC Jukebox (Dev)**。仓库中保存的开发用公钥用于固定扩展 ID。需要创建 Spotify 集成应用的发布者，请按照[创建并配置 Spotify 应用](docs/RELEASE.md#spotify-アプリの作成と設定)设置 Redirect URI 和 `TCJB_SPOTIFY_CLIENT_ID`。运行 `just --list` 可查看命令列表，运行 `just check` 可执行类型检查、测试和生产构建。

### 构建生产版

要构建生产版，请在 PowerShell 中运行以下命令。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

在 Chrome 的 `chrome://extensions`、Edge 的 `edge://extensions` 或 Brave 的 `brave://extensions` 中启用开发者模式。选择**加载已解压的扩展程序**，然后选择 **dist**。更新后，请重新加载扩展和已经打开的网页。

运行 `npm.cmd run typecheck` 可执行类型检查，运行 `npm.cmd run watch:dev` 可在文件变更时重新构建开发版。随附的许可证位于 `dist/mistlib-LICENSE`、`dist/mistai-LICENSE` 和 `dist/mistseed-LICENSE`。mistai 和 mistseed 采用 MPL-2.0 许可证。

### 在 Brave 中使用

`just install brave` 会在 Windows 的 Program Files 或 LocalAppData、macOS 的 `/Applications/Brave Browser.app`，或 Linux 的 PATH（查找 `brave-browser` 或 `brave`）中查找 Brave，并打开 `brave://extensions`。如果页面没有自动打开，请在 Brave 地址栏中输入 `brave://extensions`。

- 如果 YouTube 嵌入式播放器无法播放，请在「再生のしかた」（播放方式）中尝试「裏の YouTube タブ (ミニプレーヤーから操作)」（后台 YouTube 标签页，通过迷你播放器控制）。如果观看页面也无法播放，请通过地址栏中的 Brave Shields 检查该网站的脚本和 Cookie 拦截设置。[Brave Shields 的网站专属设置](https://support.brave.app/hc/en-us/articles/360023646212-How-do-I-configure-global-and-site-specific-Shields-settings)
- 如果无法与 GLOBAL 或好友建立 P2P 连接，请检查 `brave://settings/privacy` 中的 **WebRTC IP handling policy** 设置。**Disable non-proxied UDP** 等限制会减少可用的连接路径。放宽设置后，对等用户可能看到更多 IP 地址。[Brave 的 WebRTC 设置](https://support.brave.app/hc/en-us/articles/360017989132-How-do-I-change-my-Privacy-Settings)
- 要连接 Spotify，请在 Spotify 中注册设置页面显示的 Redirect URI。如果本地 mistl 需要允许该来源，请将 AI 设置中显示的 `chrome-extension://<ID>` 添加到 `ai.api_allowed_origins`。

## 使用方法

将 GLOBAL 设为仅接收或匿名分享后，首页、没有内容的推荐和同好页面，以及弹出窗口会显示连接进度。如果连接失败或长时间未建立，请检查网络或 VPN 设置，然后选择「重试」。

1. 首次安装或同意说明的版本更新时，请在「はじめに」（入门）中选择如何参与 GLOBAL以及是否自动导入曲目。完成选择之前，扩展不会启动 GLOBAL、好友、AI 或保管库通信，也不会自动导入曲目。同意后可从「ホーム」（首页）打开仪表板。点击工具栏上的 TC Jukebox 图标打开菜单，即可控制播放和使用快捷设置。点击「ダッシュボードを開く」（打开仪表板）可进入曲库等页面。如果仪表板已打开，扩展会复用该页面。
2. 自动导入默认关闭。开启后，在受支持的音乐网站上累计收听同一首歌 30 秒，扩展就会将它添加到曲库。对于迷你播放器中显示的曲目，可点击「＋ 追加」（添加）手动添加，或点击「♡ いいね」（喜欢）添加并点赞。已添加的曲目会显示「追加済み」（已添加）和心形图标的状态。在「ライブラリ」（曲库）中可以添加 YouTube 链接。粘贴 Spotify 曲目、专辑或播放列表链接前，请先在「设置」→「集成」中登录 Spotify。添加时可以填写标签。在 YouTube 观看页面还可以使用「＋ この曲を追加」（添加此曲）。
3. 将 GLOBAL 设置为「匿名で共有」（匿名共享）时，扩展会询问是「すべて共有 (低評価の曲を除く)」（共享全部，低评价曲目除外）还是「選んで共有 (曲ごとの共有設定を使用)」（选择共享，使用各曲目的共享设置）。新曲目默认不共享。即使开启“匿名共享你自己添加的歌曲”，来自好友曲库、GLOBAL 推荐或一起听的歌曲因完整播放或点赞而加入曲库时不会共享，从仪表板的推荐或好友卡片添加的歌曲也不会共享。每首曲目的「匿名で共有」（匿名共享）设置会保留，只有在 GLOBAL 设置为匿名共享期间才会发送曲目。来自 Spotify 的曲目须由你添加对应的 YouTube 视频链接，才有资格共享。其他参与者会收到 YouTube 视频 ID。GLOBAL 列表不包含 Spotify ID。发布前的迁移 `anonShareV2` 会将所有现有曲目的 `shared` 和 `settings.shareByDefault` 重置为 false，对旧迁移产生的设置和单独选择的设置同样处理。
4. 在「おすすめ」（推荐）中查看推荐理由，选择「おすすめミックスを再生」（播放推荐混音）即可播放喜欢的曲目和推荐曲目。显示本地化标签时，按钮文字为 **播放推荐混音**。在「ピア」（对等用户）和「好みマップ」（偏好地图）中可查看相似度及在偏好空间中的位置。
5. 网页右下角的迷你播放器默认用作后台 YouTube 标签页的遥控器。如果已有播放标签页，下一首歌会继续在该标签页播放。否则，扩展会从迷你播放器或弹出菜单识别到的网页播放中选择一个页面。如果该页面位于 `www.youtube.com`，扩展就用它的标签页播放。扩展优先选择发起操作的页面，其次考虑正在播放或最近播放的页面。YouTube Music 和其他网站的标签页不在此列。如果没有符合条件的标签页，扩展会在后台打开一个固定标签页。在弹出菜单或仪表板的「再生のしかた」（播放方式）中，可以选择「裏の YouTube タブ (ミニプレーヤーから操作)」（后台 YouTube 标签页，通过迷你播放器控制）或「サイドパネル」（侧边栏）。如果已有打开的侧边栏，就在其中播放。

### 一起听

在**好友**标签页的**一起听**中点击**创建房间**，并将 `tcjb://listen/v1/…` 邀请链接仅分享给信任的人。知道链接的任何人（除房主外最多 16 人）都可以粘贴链接并点击**加入**，房主也可以直接**邀请**在线好友（好友邀请约 10 分钟后过期）。参与者的播放队列会替换为房主的曲目，并与房主的播放、暂停、跳转进度和切歌保持同步。可共享带有 YouTube 或 Spotify 曲目 ID 的歌曲，参与者端需要有 YouTube 视频 ID 才能播放。

- 参与者始终可以调整音量和点按喜欢，只有在房主开启**允许参与者控制播放**（默认关闭）时才能控制共享播放。
- 当浏览器阻止自动播放时，参与者可点击**点按一起听**从房主当前位置继续播放。
- 如果房主在未选择**为所有人结束**的情况下点击**退出**或断线约 15 秒以上，房主权限会自动移交给其他参与者（3 人及以上的房间中，接替断线的房主需要过半数成员在线），并重置为关闭参与者控制。

### 电台

在**正在播放**页面选择**这首歌的电台**，在曲目菜单中选择**这首歌的电台**或**这位艺人的电台**，或在主页选择**为你推荐的电台**，即可持续播放与所选曲目、艺人或你的偏好相近的歌曲。选曲在本机上根据现有标签和特征完成，电台不会为此发送任何新数据。候选曲目来自你的音乐库、GLOBAL 设为「受け取るだけ」（仅接收）或「匿名で共有」（匿名共享）时的推荐，以及当前好友的音乐库。不喜欢的曲目会被排除。只有在候选曲目不足时，才会再次播放本次电台已播放过的曲目，或连续播放同一艺人的歌曲。

当前曲目之后剩余 2 首或更少时，电台会补充 10 首。电台播放期间仍可编辑队列。在队列、播放栏、工具栏菜单或侧边栏中选择**停止电台**即可恢复普通播放；清空队列或开始其他播放也会结束电台。候选曲目用尽时，电台会提示一次并停止。电台播放期间无法使用全部循环，在**一起听**中跟随房主时无法开始电台。电台状态不包含在备份中。

### 回顾

在仪表板的**回顾**中，可以按月或按年查看收听次数、歌曲数、艺人数、新添加歌曲数，以及最常听的歌曲、艺人和标签。记录规则与播放次数相同：播放到结尾的歌曲，以及在音乐网站上听到足以导入的歌曲，按天计数。跳过的歌曲不计入。从音乐库中删除的歌曲仍会保留在以往的回顾中。

记录只保存在本设备中，不会发送给好友、GLOBAL 或 AI，也不包含在保管库备份中，因此重新安装或换用其他设备时不会保留。仅保留今年和去年的记录，无法查看开始记录之前或未来的时间段。可在设置的隐私中关闭**收听记录**（默认开启），关闭后已有记录仍会保留。要删除记录，请使用“回顾”中的**清除记录**。音乐库和播放次数不会改变。

### 可视化效果

在**正在播放**页面切换到**可视化效果**后，可显示噪声球、粒子喷雾和频谱，并支持全屏、暂停画面以及调整动态效果、减少闪烁。音频响应分析仅在播放本地音频和创作的曲目时运行。扩展不会采集或分析 YouTube 的音频；播放 YouTube 时，画面会随播放进度柔和动画。

可视化效果灵感来源于 [keijiro (Keijiro Takahashi)](https://github.com/keijiro) 的作品（Lasp、Reaktion、NoiseShader、KvantSpray、Kino），其中的音频分析、渲染代码和着色器均由本项目独立实现。

---

完整指南请参阅[日文 README](README.md)。
