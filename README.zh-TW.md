# SiftCut

在自己電腦上執行的 AI 粗剪助手，為**旅行和日常 vlog** 而做，也能處理談話影片。把一個素材資料夾（幾百段也可以）
交給它，就得到一條可以在 **DaVinci Resolve 或 Final Cut Pro** 裡繼續編輯的時間軸（也會寫出給 Premiere Pro 的 XML，但還沒有人在 Premiere 裡開過）：挑出可用的鏡頭、
依旅程順序對在歌曲的節拍上；或是每句話挑最好的一次，去掉口誤和空白。每個決定都有說明，你拍的東西不會被刪除，
也不會被重新編碼，素材不會離開你的電腦。

這一頁是 [README.md](README.md)（英文，內容最完整、最新）的繁體中文摘要。兩邊不一致時，以英文版為準。

> **隱私：**分析、轉錄、畫面標籤、找節拍都在你的電腦上執行，不上傳任何東西。唯一會用到網路的是第一次下載模型。
> 可選用的「AI 導演」是你自己的 AI 工具：它會讀 SiftCut 的摘要、逐字稿和小張的縮圖表，這些會送到這個 AI 工具
> 使用的 AI 服務；素材本身不會。

## 安裝

從來沒用過終端機？[快速上手第 1 節](docs/getting-started.zh-TW.md#1-安裝只做一次)從怎麼打開終端機講起。

**最省事的裝法，不用複製原始碼。**在 Mac 的終端機裡，一行一行貼上（第一行需要 [Homebrew](https://brew.sh)；
whisper.cpp 只有處理語音時才需要）：

```sh
brew install node ffmpeg whisper-cpp
npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.10/siftcut-0.1.10.tgz
siftcut doctor
```

這裝的是發布頁上打包好的套件（SiftCut 沒有上 npm registry）。裝好之後，在任何資料夾都直接打 `siftcut`：不用 `pnpm`，
也不用設別名。要更新時，把第二行網址裡兩處版本號換成新的，再裝一次。目前只在 macOS 上這樣裝過（Node 22：不到十秒，
連同相依套件約佔 490 MB）。2026-12-27 也用 Homebrew 當時給的 Node（Node 26）裝過，並用產生的測試素材跑過一次配樂混剪；真實素材、說話內容的轉錄、預覽確認頁、第一次下載模型，都還沒在 Node 26 上跑過。

**從原始碼安裝**（想跟上最新修改，或想自己改程式）：

```sh
brew install git node pnpm ffmpeg whisper-cpp
git clone https://github.com/ouyowu/siftcut
cd siftcut
pnpm install
pnpm siftcut doctor
```

`doctor` 會檢查工具，並顯示檔案寫到哪裡。pnpm 會警告有建置腳本被略過：不用理它，沒有那些腳本 SiftCut 照樣能執行。

**Linux：**請自行安裝 Node.js 20+、pnpm 和 ffmpeg；自動測試就是在這樣的環境上跑的（見下方「目前狀態」）。要處理語音還需要
whisper.cpp：`./scripts/install-whisper.sh` 會從原始碼編譯它。執行前要先裝好 `cmake`、C++ 編譯器、`curl` 和 `tar`
（少一個就會停下來並顯示 `Missing required tool: …`）；編譯完之後，要把它產生的 `whisper-cli` 加進 `PATH`，
或設定在 `SIFTCUT_WHISPER`，腳本會顯示該用的那一行。**目前還沒有人在 Linux 上跑過這個腳本，也沒有在 Linux 上轉錄過任何東西。**

**只有從原始碼安裝才需要這一步**（用上面的套件裝法就跳過，`siftcut` 已經能用）。在 `siftcut` 資料夾裡，每條指令都是 `pnpm siftcut …`。想在任何地方直接打 `siftcut …`，還要再貼兩行設定；沒用過終端機的話，
請照 [快速上手第 1 節](docs/getting-started.zh-TW.md#1-安裝只做一次) 做。

## 第一條指令

配樂混剪（把資料夾和歌換成你自己的；從 Finder 拖進終端機視窗就會打出路徑）：

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
```

第一次執行會下載模型（約 250 MB，只下載一次）：每個模型開始時會說明大小，下載中會顯示進度。要放好幾首歌，就接在同一個 `--music` 後面：`--music one.mp3 two.mp3`。

素材不夠填滿你要的長度時，`go` 還是會把能剪的剪出來，時間軸和 `preview.mp4` 照樣寫好，最後以結束代碼 2 收尾：畫面上會有
`preflight: draft (exit code 2)` 和一行以 `[short_of_target]` 開頭的說明（附上實際剪到幾秒），用 `pnpm siftcut` 執行時還會多一行
`ELIFECYCLE Command failed with exit code 2.`。這不是程式出錯：先看預覽，再加素材，或把 `--length` 改短。

對著鏡頭說話的影片（影片裡講中文時要加 `-l zh`；`--lang zh` 只改變訊息的語言）：

```sh
siftcut go ~/Footage/tripod-video -l zh
```

混剪結束時會列出寫了哪些檔案：先看 `preview.mp4`，再在剪輯軟體裡打開 `timeline.fcpxml`。說話影片不一樣：它會在瀏覽器打開
預覽確認頁，在那裡檢查、修改，再按 **Export timelines**；從頁面匯出不會產生 `preview.mp4`（要的話執行 `siftcut export <資料夾>`），
用完在終端機按 Ctrl+C 停止。

新手要先知道的幾件事：

- **檔案在哪裡：**沒有另外設定時，結果在素材資料夾裡的 `.siftcut/export/`，Finder 預設不顯示（按 ⌘ + Shift + . 顯示）。
  想集中放在別處就設 `SIFTCUT_HOME`，見[快速上手第 2 節](docs/getting-started.zh-TW.md#2-檢查工具決定檔案放哪裡doctor)。
- **中文語音的模型比較大：**加 `-l zh` 時，第一次會多下載約 575 MB（混剪的約 250 MB 之外）。
- **再跑一次不會重剪：**已經有的 `cut_plan.json` 可能有你的修改，`go` 會留著它，分析結果也會重複利用。
- **在 Mac 的 DaVinci Resolve 裡打開：**用 Workspace → Scripts → **SiftCut import …**，一次帶進時間軸、標記和 HDR／Log 素材
  需要的 LUT；直接手動匯入 `timeline.fcpxml` 的話，Resolve 不會讀標記。Final Cut Pro：File → Import → XML。
  Premiere Pro 用 `timeline.xml`，還沒有人在 Premiere 裡開過。
- **直式和繁體字幕：**`--aspect 9:16` 剪直式；`export --taiwan` 把字幕和字卡寫成繁體、台灣用詞。
- 更多常見問題：[docs/faq.zh-TW.md](docs/faq.zh-TW.md)。

**一步一步的做法、每條指令在真實素材上顯示的輸出、常見錯誤：**
[docs/getting-started.zh-TW.md](docs/getting-started.zh-TW.md)。

## 目前狀態

還在早期。每個步驟都能跑，也都有用產生的測試素材做的自動測試；下表是在真實素材上試到什麼程度（完整紀錄和速度數字見 [docs/tested.md](docs/tested.md)，英文）：

| | 試過的素材 | 結果 |
|---|---|---|
| 配樂混剪（`go --music`） | 一趟日本旅行：200 段、84 分鐘、45 GB | 已匯入 DaVinci Resolve 21：剪接點在節拍上，疊化和歌曲都對得上 |
| 有 B-roll、片頭預告和配樂的談話 vlog（AI 導演） | 同一趟旅行的兩集，各 10 分鐘 | 已匯入 Resolve：片段、B-roll、標題、淡入淡出都在 |
| 鏡頭搜尋和標籤（`tag`、`find`）：**Beta** | 從日本旅行抽 50 格，人眼判斷 | 50 格裡有 35 格第一個標籤合適：食物、房間、街道、夜景、動物是對的；遊樂場、玩具、展覽攤位、招牌會落到最接近的標籤。「不可用」分數（**Experimental**）標了其中 10 格，沒有一格真的不可用，所以它只會降低鏡頭被選中的機會 |
| 預覽確認頁（`review`） | 第一集 10 分鐘：225 句、74 段 | 保留、剔除、移動、換另一次錄的、調停頓、復原、從頁面匯出，都會寫進 `cut_plan.json`；給瀏覽器用的 540p 副本花了 11 分鐘、221 MB。在實際的瀏覽器裡可以播放（連續換七段素材）；聲音還沒檢查；手機寬度的版面只在無頭 Chrome 裡用 390 px 看過，沒在真的手機上試 |
| 談話影片的重錄挑選：**Experimental** | 日本旅行裡說了兩次的 25 句（不是刻意重錄） | 一口氣重複說的句子（「咖啡咖啡」）有 5/25 排在乾淨那句前面；還沒在真正的重錄素材上試過 |
| 剪之前先把一趟旅行分成幾集、幾個段落（`catalog`、[series](docs/series.md)）：**Experimental** | 一趟海島旅行：238 段、289 分鐘 | 不到 10 分鐘做完目錄，由 AI 工具分成 4 集；其中三集照大綱剪了。只在這一批素材上試過 |
| 活潑的綜藝風格（推近、反應字卡、字卡音效）：**Experimental** | 同一趟旅行的幾支粗剪 | 推近的關鍵影格和標題可以匯入 Final Cut Pro 和 Resolve，匯入後仍可編輯；用它做過一條 9 分半的粗剪，還沒有人在剪輯軟體裡把它做完 |
| Final Cut Pro 13 | 一支 3 分鐘混剪（139 段的海島旅行）、一支 10 分鐘的談話影片、整理好的事件（`organize`）；一支 60 秒、27 個鏡頭的混剪，從匯入做到匯出 | 匯入時沒看到警告；片段、疊化、標記、關鍵影格、關鍵字和它再匯出的 XML 逐項相符。靜音的鏡頭曾經播出現場音；現在寫成 −96 dB，那條 60 秒混剪匯出的影片在歌曲底下沒有現場音（經量測，沒有人實際聽過）。畫面和 SiftCut 的預覽一致（每個鏡頭比對一格）。iPhone 的 HDR（HLG）片段曾經過曝；現在有 HDR 的粗剪會寫成 FCPXML 1.11，看起來正常（一條 9 分半的粗剪裡用了 12 處）。Log 素材的顏色沒有檢查 |
| Premiere Pro、CDL | | **還沒有匯入過**（Premiere 用的 XML 和 OTIO 可以匯入 Resolve）。含中文、空格、`&`、`"`、`#`、`%`、`<>`、`'` 的路徑，每種格式寫出後都能讀回（有自動測試；沒有用真實素材試過這樣的路徑，也沒有匯入） |
| 標記（每一段入選的原因） | 日本混剪，Resolve 21 | Resolve 不讀 FCPXML 裡的標記；用匯入腳本（Mac）或 `timeline-markers.edl` 可以全部帶進去，含顏色和備註 |

語音：英文和中文（whisper 的其他語言沒試過）。主要平台是 macOS。

**Linux：**每次修改都會在 Linux 上通過整套測試（GitHub 的 Ubuntu 執行環境、x64、Node 20，只另外安裝 ffmpeg），
但其中 5 條轉錄測試和 1 條真實標籤模型的測試會被略過，因為執行環境裡沒有 whisper.cpp 和那個模型。
也就是說，掃描、產生剪輯表、混剪和匯出在 Linux 上有測試跑過；**語音轉錄、真實的標籤模型，以及用真實素材完整剪一支，
都還沒有在 Linux 上跑過。**完全沒試過的：在一台乾淨的 Mac 上照三行從頭裝起、ARM 的 Linux、Linux 上用 Node 20 以外的版本跑測試、Windows。Mac 上的測試是用 Node 22 跑的。

## 接上 AI 工具

Claude Code、Codex CLI、Gemini CLI 的註冊指令見
[docs/getting-started.zh-TW.md 第 8 節](docs/getting-started.zh-TW.md#8-可略過接上-ai-工具mcp)；工具清單和隱私說明見
[docs/mcp.md](docs/mcp.md)（英文）。

## 文件

[快速上手](docs/getting-started.zh-TW.md) · [新手最常問的問題](docs/faq.zh-TW.md) · 英文文件：[配樂混剪逐步說明](docs/montage.md) · [哪些試過、哪些還沒](docs/tested.md) · [拍攝](docs/shooting.md) · [分集](docs/series.md) ·
[剪輯配方](docs/presets.md) · [AI 導演](docs/mcp.md) · [預覽確認頁](docs/review.md) · [匯出](docs/export.md) ·
[和成品對照](docs/compare.md) · [調色](docs/color.md)。簡體中文版在 [`docs/zh/`](docs/zh/)。

## 授權

AGPL-3.0-or-later。命令列、引擎和 MCP 伺服器免費、開源，以後也是。詳見 [README.md](README.md#license)。
