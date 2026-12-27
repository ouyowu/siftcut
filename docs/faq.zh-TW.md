# 新手最常問的問題

這裡每個回答都出自程式本身、它的文件，或實際跑過的結果；還沒試過的地方會直接寫明。
一步一步的做法和每條指令的輸出：[getting-started.zh-TW.md](getting-started.zh-TW.md)。
English: [faq.md](faq.md)

## 1. 安裝：那個警告，還有 `siftcut: command not found`

- SiftCut 沒有上 npm registry。可以裝發布頁上打包好的套件（三行，需要 Node.js 20 以上），也可以從原始碼執行（五行，另外需要
  pnpm）。兩種裝法都在 README 的 [安裝](../README.zh-TW.md#安裝)。
- `pnpm install` 結尾會出現「Ignored build scripts: esbuild, onnxruntime-node, protobufjs」，不用理它。
  onnxruntime-node 的腳本只會去抓 SiftCut 用不到的 GPU（CUDA）函式庫；另外兩個不跑腳本也能用。
- `siftcut: command not found`：用套件裝的話，表示 `npm install -g` 那一行沒有跑完，再貼一次並看它最後幾行。
  從原始碼裝的話，在資料夾裡指令是 `pnpm siftcut …`；想在任何地方直接打 `siftcut`，照 README 的 Install 一節加一次別名。
- Linux：自行安裝 Node.js 20+、pnpm 和 ffmpeg。每次修改都會在這樣的環境（Ubuntu、x64、Node 20）上通過整套測試，
  但轉錄測試和真實標籤模型的測試會被略過。要處理語音，執行 `./scripts/install-whisper.sh`：它會從原始碼編譯
  whisper.cpp，執行前要先裝好 `cmake`、C++ 編譯器（`c++`）、`curl` 和 `tar`；少一個就會停下來並顯示
  `Missing required tool: <tool>`。結束時它會顯示 `whisper-cli` 放在哪裡：把那個資料夾加進 `PATH`，或把
  `SIFTCUT_WHISPER` 設成那個檔案，否則 `doctor` 仍會顯示 `MISSING`。**目前還沒有任何人在 Linux 上跑過這個腳本
  和轉錄**；如果你試了，請回報結果。
- Windows：完全沒有試過。

## 2. `siftcut doctor` 顯示 `MISSING`

- 缺 `ffmpeg` 或 `ffprobe`：兩個都是必要的，`doctor` 會回傳結束代碼 1。安裝 ffmpeg（`brew install ffmpeg`），
  或用 `SIFTCUT_FFMPEG`、`SIFTCUT_FFPROBE` 指向你自己的版本。
- 缺 `whisper`：只有處理語音才需要它，所以 `doctor` 仍以 0 結束，配樂混剪照樣能做。要處理語音時，
  `brew install whisper-cpp`（Linux 用上面的腳本），或把 `SIFTCUT_WHISPER` 設成你的 `whisper-cli`。
- `MISSING SIFTCUT_HOME is <path>, but that folder does not exist`：SiftCut 不會自己默默在別處建這個資料夾。
  把它所在的硬碟接上，或先建好資料夾（`mkdir -p <path>`）。

## 3. 第一次執行像是卡住了

多半是正在下載模型。從 0.1.9 起，每次下載開始時會說明是什麼模型、有多大
（`Downloading the image model (156 MB, only this once) to …`），接著顯示下載到哪裡（`79 of 156 MB (51%)`）；
在記錄檔或 AI 工具裡，這一行每十秒出現一次。0.1.9 之前什麼都不顯示。每個模型只下載一次，之後 SiftCut 可以離線執行。

| 用途 | 下載了什麼 | 磁碟上實測的大小（2026-12-27） |
|---|---|---|
| 橫式混剪 | CLIP、判斷畫面有沒有擺正的模型、節拍模型 | 247 MB |
| 直式或方形混剪 | 找出每個鏡頭主體的模型 | 再多 43 MB |
| 中文語音 | whisper `large-v3-turbo-q5_0` 和人聲偵測模型 | 再多約 575 MB |
| 英文語音 | whisper `base.en`（README 的表格寫 148 MB） | 寫本頁時沒有下載 |

- 連不上或連續 30 秒低於 1 kB/s 的下載會重試（三次），之後失敗並顯示 `Could not download …` 或
  `Could not load … (downloaded once from huggingface.co into …)`。網路恢復後再跑一次同一條指令。
- 模型放在哪裡：`~/.cache/siftcut/models`；設了 `SIFTCUT_HOME` 時是 `$SIFTCUT_HOME/models`；也可以用
  `SIFTCUT_MODELS_DIR` 指定資料夾。`siftcut doctor` 會顯示目前使用的資料夾。
- 已經有 whisper 模型檔的話：`siftcut transcribe <資料夾> --model /path/to/ggml-model.bin`。

## 4. 轉錄很慢

- 英文用 `base.en`。中文和其他語言用 `large-v3-turbo-q5_0`，比較慢：先前的測試裡，4 個 CPU 核心大約是即時速度；
  在測試用的 Mac 上，一趟 84 分鐘的旅行花了 16 分鐘（README 的 Limits）。在 M5 Pro 上，2 分 52 秒的中文花了
  52 秒（當時機器正在忙別的）。
- 幾乎沒有聲音的素材，以及聽不到人聲的素材，根本不會送去給 whisper。
- 再跑一次時，沒有變動的素材會沿用原本的逐字稿。
- `-t <n>` 設定執行緒數（預設用全部核心）。`--model <名稱>` 換模型；拿只懂英文的模型去轉其他語言，會停在
  `The model … only knows English`。
- 在 Mac 上，用 Homebrew 裝的 whisper.cpp 內建 Metal 加速。

## 5. 手機素材和「Variable frame rate」

- 素材的影格間隔不規則時，`scan` 會標記它（`VFR!`）並警告：`Re-run with --fix-vfr to make a CFR proxy.`
- `siftcut scan <資料夾> --fix-vfr` 只替這些素材做固定影格率的副本，放在工作資料夾的 `proxies/`。
  原始檔不會被更動。`siftcut go` 會自動開啟這個選項。
- 如果之前已經轉錄、產生過剪輯表，做完之後要再跑一次 `transcribe`、`plan` 和 `export`。
- 不是每段手機素材都會被標記：2026-12-27 試的 12 段 iPhone 素材沒有一段被標記，這個選項也沒有產生副本。
  `--fix-vfr` 目前只在產生的測試素材上看過它實際運作。

## 6. HLG 素材在 DaVinci Resolve 裡過曝，或偏黃發灰

- 過曝：開了 Resolve 的自動色彩管理。試過的那段 iPhone HLG 素材被它弄到過曝；如果再套上 SiftCut 的 LUT，
  素材會被轉換兩次。
- 偏黃發灰：色彩管理是關的（DaVinci YRGB，本來就該這樣），但轉換用的 LUT 還沒套到素材上。在 Resolve 裡，
  FCPXML 沒辦法替素材套用 LUT。
- 在裝了 Resolve 的 Mac 上，`siftcut export` 會把 LUT 放進 Resolve 的 LUT 資料夾，並在 Workspace → Scripts
  裡加兩個項目：**SiftCut import \<資料夾名\>-\<編號\>**（新專案、時間軸、標記、LUT 一次完成）和
  **SiftCut LUT \<資料夾名\>-\<編號\>**（替你手動匯入的時間軸套 LUT）。色彩管理開著的時候，腳本什麼都不套，
  並留下一個紅色標記說明原因。設定 `SIFTCUT_RESOLVE=off` 可以讓 SiftCut 不寫這些東西。
- 其他平台要手動做：見 [export.md 的「Colour: the LUTs in DaVinci Resolve」](export.md)。
- Final Cut Pro 13：含 HLG 或 PQ 素材的粗剪會寫成 FCPXML 1.11，試過的 iPhone HLG 素材看起來正常。
- 沒試過：Log 素材搭配這些腳本、App Store 版的 Resolve。

## 7. 匯入 DaVinci Resolve 之後沒有標記

Resolve 不讀 FCPXML 裡的標記。可以用上面的 **SiftCut import**（它會把標記加上去）；或是手動匯入之後，
在 Media Pool（媒體池）對時間軸按右鍵：Timelines → Import → Timeline Markers from EDL → `timeline-markers.edl`
（rejects 時間軸用 `rejects-markers.edl`）。每個理由在 `decisions.md` 裡也都有。

## 8. Premiere Pro

**還沒有任何人把它匯入過 Premiere。**`export` 會寫出 `timeline.xml`（Final Cut Pro 7 XML，Premiere 讀得懂；
它不讀 FCPXML，也不讀 OTIO）。目前這個檔案只用 OpenTimelineIO 自己的 FCP 7 轉接器讀回來核對過，
並匯入過 Resolve。和 FCPXML 相比，預期會有這些差別：硬切、沒有音訊淡入淡出（全選後按 ⌘⇧D）；
標記在序列上、沒有顏色；直式序列不會自動裁切；沒有推近的關鍵影格、可編輯的標題和片尾淡出。
細節見 [export.md 的「Open in Premiere Pro」](export.md)。如果你試了，請回報結果：
<https://github.com/ouyowu/siftcut/issues>。

## 9. 我的素材會被上傳到哪裡嗎？

- 不會。掃描、轉錄、標籤、找節拍、調色和預覽確認頁（`127.0.0.1`，只有這台電腦連得到）全部在本機執行。
  唯一會用到網路的，是第一次下載模型。SiftCut 使用的 ONNX 執行環境有一個使用情況回報功能，
  每次載入模型之前都會先把它關掉，並有測試檢查這一點。
- 使用可選的 AI 導演（MCP）時，你自己的 AI 工具會收到逐字稿、小張的縮圖表、檔名、拍攝時間和 brief，
  並把這些送到它所使用的服務。跑過 `siftcut review` 之後，它還會拿到每段素材那個 540p 小副本的**路徑**；
  能看影片的 AI 工具可能會打開它。你的原始檔永遠不會交給它。見 [mcp.md 的「Privacy」](mcp.md)。
- 想要完全不送任何東西給 AI 服務，就不要用 MCP：談話影片用 `siftcut plan`，混剪用 `siftcut go --music`。

## 10. 最後出現「exit code 2」

素材不夠填滿你要的長度。`go` 還是把能剪的剪出來，時間軸和 `preview.mp4` 都寫好了，並且會說明：
`preflight: draft (exit code 2): 1 gap open in cut_plan.json`，接著是
`Your cut is ready: … s (you asked for … s; the footage is too short to fill it without repeating a shot). Watch …/preview.mp4.` 和
`preflight: draft, exit code 2 [short_of_target]`
這裡的「gap」指的是結尾少掉的長度，不是時間軸中間有空洞：時間軸只是比較短。先看預覽，再加素材，或把 `--length` 改短。
從原始碼執行時，pnpm 還會多一行 `ELIFECYCLE Command failed with exit code 2.`。

## 11. 怎麼看版本，怎麼移除？

`siftcut --version` 會顯示版本。用套件裝的話，移除指令是 `npm uninstall -g siftcut`。SiftCut 寫出的東西還會留著：
模型（`~/.cache/siftcut/models`，或 `SIFTCUT_HOME` 裡的 `models` 資料夾）和分析結果（每個素材資料夾裡的 `.siftcut`，
或 `SIFTCUT_HOME`）。想把空間拿回來，在 Finder 裡把這些資料夾刪掉即可。你的素材不在這些資料夾裡。

## 12. 產生的檔案在哪裡？我在 Finder 裡找不到

沒有另外設工作資料夾的話，它們在素材資料夾裡一個叫 `.siftcut` 的資料夾，時間軸和 `preview.mp4` 在 `.siftcut/export/`。
Finder 預設不顯示以點開頭的名稱：按 ⌘ + Shift + .（句點）就會顯示。`go` 和 `export` 結束時有一行會寫出資料夾的位置（`Everything is in …`），
在終端機裡打 `open "<那個路徑>"` 就能打開它。想把所有東西集中放在你自己選的地方，就設定 `SIFTCUT_HOME`
（[快速上手第 2 節](getting-started.zh-TW.md#2-檢查工具決定檔案放哪裡doctor)），之後素材旁邊就不會寫任何東西。

## 13. 需要哪個版本的 Node.js？

Node.js 20 以上。這個套件用 Node 22 裝過、跑過；2026-12-27 也用 Homebrew 當天給的 Node（Node 26）裝過，
在那上面用產生的測試素材跑過一次配樂混剪，其他的都還沒跑。`node --version` 會顯示你的版本。

## 14. 我又跑了一次 `go`，剪出來的東西沒有變

這是故意的：已經存在的 `cut_plan.json` 可能有你改過的地方，所以 `go` 會留著它，只重做其餘的部分。
要修改對著鏡頭說話的粗剪，用預覽確認頁（`siftcut review <資料夾>`），或請你的 AI 工具改。要讓混剪從頭重剪：
`siftcut montage <資料夾> --force`；說話影片則是 `siftcut plan <資料夾> --force`。兩者都會先把舊的粗剪備份起來。

## 15. `-l zh`、`--lang zh`、`--taiwan` 各是什麼？

- `-l zh`（`--language zh`）是說**素材裡講的話**是中文。不加的話，SiftCut 會當成英文來轉錄。
- `--lang zh` 只改變 SiftCut **自己顯示的訊息**用什麼語言（有這個選項的指令才有），不會改變粗剪。
- `--taiwan` 用在 `export`，把**字幕和字卡**寫成繁體中文、台灣用詞。

## 16. 在預覽確認頁按了「Export timelines」，`preview.mp4` 在哪裡？終端機為什麼還在忙？

從頁面匯出會寫出時間軸、沒選上的片段和 `decisions.md`，但不會產生 `preview.mp4`：頁面本身就是預覽。
要 `preview.mp4` 的話執行 `siftcut export <資料夾>`。終端機還在忙，是因為頁面是由它提供的；每次修改都已經存好，
用完之後在終端機按 Ctrl+C 就可以。

## 17. 用三行安裝之後，我的 AI 工具能用 SiftCut 嗎？

可以。要註冊的指令是 `siftcut --mcp`；在 Claude Code 裡是
`claude mcp add --scope user siftcut -- siftcut --mcp`。如果 AI 工具找不到它，就填 `which siftcut` 顯示的完整路徑。
其他工具見 [AI 導演](mcp.md)（英文）。這樣啟動時，伺服器回報了它的 16 個工具；還沒有人用套件安裝的方式讓 AI 導演完整剪過一條。
