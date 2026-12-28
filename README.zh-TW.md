# SiftCut

給剪**旅行和日常 vlog**、**對鏡頭說話影片**的人：把一個素材資料夾變成可編輯的時間軸，接著在 **DaVinci Resolve 或 Final Cut Pro** 裡繼續剪。也會寫出 Premiere XML，但還沒試過匯入 Premiere。

兩條路線任選：旅行素材配樂混剪；或保留你說的內容、剪掉口誤和空白的談話影片。每個決定都有說明；素材留在你的電腦，不會被刪除或重新編碼。

這一頁是 [README.md](README.md)（英文，內容最完整、最新）的繁體中文摘要。兩邊不一致時，以英文版為準。

> **隱私：**分析、轉錄、畫面標籤、找節拍都在你的電腦上執行，不上傳任何東西。唯一會用到網路的是第一次下載模型。
> 可選用的「AI 導演」是你自己的 AI 工具：它會讀 SiftCut 的摘要、逐字稿和小張的縮圖表，這些會送到這個 AI 工具
> 使用的 AI 服務；素材本身不會。

## 安裝

在 macOS 的終端機安裝發布版（需要 [Homebrew](https://brew.sh)；whisper.cpp 只有處理語音時才需要）。每行各跑一次：

```sh
brew install node ffmpeg whisper-cpp
npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.16/siftcut-0.1.16.tgz
```

檢查工具：

```sh
siftcut doctor
```

## 第一條指令

選一條路線，並把範例路徑換成你自己的（把資料夾從 Finder 拖進終端機視窗，就會打出路徑）：

- **旅行配樂混剪：**
  ```sh
  siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
  ```
- **談話影片：**
  ```sh
  siftcut go ~/Footage/talk -l zh
  ```
  `-l zh` 是影片裡講中文時才加（講英文就拿掉）。它會先問幾個關於這支影片的問題。

混剪預設會把 `preview.mp4` 和 `timeline.fcpxml` 寫到素材資料夾裡的 `.siftcut/export/`；在 Resolve 或 Final Cut 打開時間軸後可以繼續編輯。談話影片會打開預覽確認頁；按 **Export timelines** 後，可編輯時間軸會寫進同一個 export 資料夾。`preflight: draft` 表示素材長度不夠你要求的長度，但粗剪仍已完成，不是錯誤。

先知道這幾件事：

- **第一次執行會下載模型：**混剪約 250 MB，講中文的影片再多約 575 MB，只下載一次，會顯示大小和進度；之後可以離線使用。
- **`.siftcut` 在 Finder 裡預設看不到：**按 ⌘ + Shift + . 顯示。想集中放在別處就設 `SIFTCUT_HOME`，見[快速上手第 2 節](docs/getting-started.zh-TW.md#2-檢查工具決定檔案放哪裡doctor)。
- **再跑一次不會重剪：**已經有的 `cut_plan.json` 可能有你的修改，`go` 會留著它，分析結果也會重複利用。
- **在 Mac 的 DaVinci Resolve 裡打開：**用 Workspace → Scripts → **SiftCut import …**，一次帶進時間軸、標記和 HDR／Log 素材
  需要的 LUT；直接手動匯入 `timeline.fcpxml` 的話，Resolve 不會讀標記。Final Cut Pro：File → Import → XML。
- **混剪的快慢：**加 `--pace relaxed`（舒緩）、`standard`（標準，預設）或 `tight`（快節奏），切點都還在節拍上。
- **直式和繁體字幕：**`--aspect 9:16` 剪直式；`export --taiwan` 把字幕和字卡寫成繁體、台灣用詞。
- **更新：**把上面 `npm install` 那行網址裡兩處版本號換成新的，再裝一次。目前只在 macOS 上這樣裝過。
- **從原始碼安裝、Linux：**見[快速上手第 1 節](docs/getting-started.zh-TW.md#1-安裝只做一次)。還沒有人在 Linux 上轉錄過任何東西。

第一次用終端機？看[快速上手](docs/getting-started.zh-TW.md)，裡面有[常見錯誤](docs/getting-started.zh-TW.md#9-常見錯誤)；還是卡住的話，[到 GitHub 開 issue](https://github.com/ouyowu/siftcut/issues/new/choose)（請勿上傳原始素材）。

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
