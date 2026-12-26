# 快速上手：從零到第一條粗剪

兩條路線，最後都得到一條可以在剪輯軟體裡打開的時間線：

- **配樂混剪**：一條指令（`go --music`）。
- **口播影片**：`scan` → `brief` → `transcribe` → 出剪輯表（用規則，或讓你的 AI 用戶端當導演）→ `review` → `export`。

本頁每條指令都在 2026-12-27 於 Apple M5 Pro 上實際跑過，素材是真實的 4K 旅行影片（33 段、8.8 GB、DJI、
中文口語），版本是提交 `e3e66e4`。貼出的輸出就是指令印出來的內容，只把資料夾路徑縮寫成 `~/Footage/…` 和
`~/siftcut-home/…`。跑的時候這台 Mac 同時在忙別的工作，所以耗時請當作「不會比這更快」來看；沒有在其他機器上計時。
當天**沒有**試過的項目列在[最後](#本頁沒有試過的事)。

English: [getting-started.md](getting-started.md)

## 1. 安裝

SiftCut 還沒上 npm，要從原始碼執行。在 Mac 的終端機裡（第一行需要 [Homebrew](https://brew.sh)；`whisper-cpp`
只有處理語音時才需要）：

```sh
brew install git node pnpm ffmpeg whisper-cpp
git clone https://github.com/ouyowu/siftcut
cd siftcut
pnpm install
pnpm siftcut doctor
```

`pnpm install` 結尾會警告有建置腳本被略過（esbuild、onnxruntime-node、protobufjs），不用理它：SiftCut 不需要
那些腳本。

在這個資料夾裡，每條指令都是 `pnpm siftcut …`。想在任何地方直接打 `siftcut …`（本頁後面都這樣寫），加一次別名
即可，做法見 README 的 [Install](../README.md#install)。

在 Linux 上，第一行要換成你自己的安裝方式：用系統的套件管理工具安裝 Node.js 20+、pnpm 和 ffmpeg；要處理語音時再執行
`./scripts/install-whisper.sh`（需要先有 `cmake`、C++ 編譯器、`curl`、`tar`，編譯完要把 `whisper-cli` 加進 `PATH`
或設定在 `SIFTCUT_WHISPER`）。本頁的內容沒有任何一項在 Linux 上跑過；自動測試在 Linux 上涵蓋了什麼，見 README 的
[Status](../README.md#status)。

## 2. 檢查工具：`doctor`

```sh
siftcut doctor
```

```text
ok      ffmpeg   ffmpeg version 9.1 Copyright (c) 2000-2026 the FFmpeg developers
ok      ffprobe  ffprobe version 9.1 Copyright (c) 2007-2026 the FFmpeg developers
ok      whisper  whisper.cpp

data    models: ~/siftcut-home/models
        analysis: ~/siftcut-home/projects/<folder>-<id>
```

最後兩行說明檔案寫到哪裡。預設會把分析結果寫進素材資料夾裡的 `.siftcut`。不想在素材資料夾裡留任何東西，就在
開始前建一個資料夾並設成 `SIFTCUT_HOME`（本頁就是這樣做的）：

```sh
mkdir -p ~/siftcut-home
export SIFTCUT_HOME=~/siftcut-home
```

你的素材只會被讀取。模型在第一次用到時下載一次，下載時沒有進度條：見下面的
[第一次執行會下載模型](#第一次執行會下載模型)。

## 3. 路線 A：一條指令做混剪

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
```

它會跑六個步驟，每步印一個標題。以下摘自 33 段素材那次：

```text
[1/6] Scanning the footage (unchanged clips are reused)
  ✗ DJI_20250302125915_0148_D.MP4    0.43s   29.970fps  REJECT:misfire no-audio
32/33 clips are candidates.
[2/6] What each shot shows (local AI; tagged clips are reused)
33 clips; 27 stretches look unusable (misfire, out of focus, too dark, not upright…): marked only, nothing removed.
[3/6] The songs' beats
1. 02_TravelVlog_beats.mp3: 2:02.6, 94.01 BPM, 193 beats. The loudest beats start at 0:00.0.
[4/6] Montage
23 shots from 17 clips (of 60 usable shots), 60.0 s, cut on the beats of 1 song (94.01 BPM).
[5/6] Colour: each clip's camera profile, then exposure and colour evened out
[6/6] Timelines for Resolve / Premiere / Final Cut, and a preview
3840x2160, 23.976 fps, 60.0s, 23 pieces, 0 to review
preflight: pass (exit code 0): 23 segments from 17 files, every one bound.
```

接著它會列出寫了哪些檔案、怎麼打開（見第 7 節）。這次從頭到尾花了 **4 分 20 秒**，寫出一支 60 秒的
`preview.mp4`（12 MB）。

- `--aspect 9:16` 做直式（[第 10 節](#10-其他指令實際跑的結果)）；`--lang zh` 讓訊息用中文顯示（本頁沒有跑）。
- 隨時可以再跑一次：掃描、標籤、節拍資料會重複使用，已有的 `cut_plan.json` 會保留。

### 第一次執行會下載模型

同一條指令又跑了一次，這次把 `SIFTCUT_HOME` 指到一個全新的空資料夾，裡面什麼都沒有。結果結束代碼 0，
花了 4 分 22 秒，和模型已經在的時候一樣：在這條網路上，下載只花了幾秒。下載時畫面上每一步只有一行字，
然後就沒有動靜，直到那一步繼續：

```text
[2/6] What each shot shows (local AI; tagged clips are reused)
Tagging what each shot shows, on this computer (first downloading models, about 250 MB, once; no progress is shown)…
[3/6] The songs' beats
Downloading the beat model (10 MB) to ~/siftcut-home/models ...
```

網路慢的時候，這段沒有動靜的時間可能長達幾分鐘；它沒有卡住。下載了什麼（事後在磁碟上量的）：

| 什麼時候 | 下載了什麼 | 磁碟上的大小 |
|---|---|---|
| 橫式混剪（`go --music`） | CLIP（鏡頭拍的是什麼，162 MB）、判斷畫面有沒有擺正的模型（81 MB）、節拍模型（10 MB） | 共 252 MB |
| 直式或方形混剪（`--aspect 9:16`） | 找出每個鏡頭主體的模型；訊息寫「~43 MB, once」 | 再多 41 MB |
| 中文語音（`-l zh` / `--language zh`） | whisper `large-v3-turbo-q5_0`（檔案 574 MB）和人聲偵測模型（2 MB） | 再多 563 MB |

英文語音（`base.en`）本頁沒有下載。下載完之後，SiftCut 可以離線執行。

## 4. 路線 B：口播影片，一步一步來

`siftcut go ~/Footage/talk` 會一次做完下面所有步驟，並在終端機裡問 brief 的問題（素材講中文時加 `-l zh`；
`--lang zh` 只改變訊息的語言）。下面是同一件事拆開來做，
腳本或 AI 代理也只能這樣做（那裡沒有人回答問題）。範例是四段素材，共 2 分 52 秒的中文口語。

### 4.1 掃描

```sh
siftcut scan ~/Footage/talk
```

```text
  ✓ DJI_20250302131425_0149_D.MP4   46.64s   25.000fps
  ✓ DJI_20250302135451_0152_D.MP4   69.52s   25.000fps  3-scenes
  ✓ DJI_20250302135611_0153_D.MP4   28.44s   25.000fps
  ✓ DJI_20250302172202_0159_D.MP4   27.52s   25.000fps

4/4 clips are candidates.
manifest: ~/siftcut-home/projects/talk-52af3776/manifest.json
```

四段素材花了 33 秒。手機拍的可變影格率素材，加上 `--fix-vfr`。

### 4.2 Brief（剪輯配方）

`siftcut presets` 會列出剪輯配方（explainer、commentary、review、interview、short-clip、narrated-vlog、
event-recap、selects）。在終端機裡，`siftcut brief ~/Footage/talk` 會問你選哪個，再問幾個問題。不在終端機裡時，
要指定配方，並用 `--set` 回答它的欄位：

```sh
siftcut brief ~/Footage/talk --preset narrated-vlog --set subject="Tokyo food and a small hotel room" --set arc=chronological --yes
```

```text
Saved: ~/siftcut-home/projects/talk-52af3776/edit_brief.json
  preset narrated-vlog · pacing standard · length auto · 16:9 · order time
Next: siftcut transcribe, then siftcut plan or your AI director
```

### 4.3 轉錄

```sh
siftcut transcribe ~/Footage/talk --language zh
```

```text
DJI_20250302135611_0153_D.MP4  (8 sentences, 0 NG)
     2.26–3.63    ✓                            这个小厨房
     4.11–10.37   ✓                            还能用这个电磁炉还能洗衣服
    10.60–10.85   ✓                            行了
    11.50–12.67   ✓                            可以了
4 transcribed, 0 reused. manifest: ~/siftcut-home/projects/talk-52af3776/manifest.json
```

（上面是程式的原始輸出：whisper 轉出的是簡體字。匯出時加 `--taiwan`，字幕和標題會轉成繁體、台灣用詞；
這個選項本頁沒有跑。）

2 分 52 秒的語音花了 52 秒。預設是英文（不加 `--language`）。人名、品牌轉錯時，加上
`--vocab "名稱一, 名稱二"` 再跑一次。

### 4.4 出剪輯表

**用規則，不用 AI：**

```sh
siftcut plan ~/Footage/talk
```

它會印出每一段保留的內容和理由，再印出每個保留或縮短的停頓，最後一行是：

```text
64 segments, 143.1s, 0 to review (?). ~/siftcut-home/projects/talk-52af3776/cut_plan.json
```

**讓你的 AI 用戶端當導演：**先把 SiftCut 註冊到用戶端（[第 8 節](#8-接上-ai-用戶端mcp)），再對它說：
「用 siftcut 幫 /完整/路徑/Footage/talk 做一條粗剪。」它會讀 brief、每段素材的逐字稿和縮圖表，通過 SiftCut
的檢查後存成 `cut_plan.json`。它看得到什麼、能寫什麼，見 [mcp.md](mcp.md)。

兩種做法的結果都是 `cut_plan.json`，一個純文字檔。手動改過之後，用 `siftcut plan ~/Footage/talk --check` 檢查：

```text
preflight: pass (exit code 0): 64 segments from 4 files, every one bound.
cut_plan.json: 64 segments, 143.1s.
```

### 4.5 審片

```sh
siftcut review ~/Footage/talk
```

```text
Making small copies of the clips for the browser (only the first time; kept in the work folder)...
  review copies 4/4
Review page: http://127.0.0.1:4600/  (Ctrl+C to stop; every change is already saved to cut_plan.json)
```

頁面會在瀏覽器打開：每一句依剪輯順序排列，可以保留、剔除、換另一次錄的、把停頓調短或調長、復原，還有
**Export timelines**（匯出時間線）。只有你自己的電腦連得到這個頁面。加 `--no-open` 不自動開瀏覽器，
`--port` 換連接埠。每個按鈕的作用見 [review.md](review.md)。

### 4.6 先檢查，再匯出

`check` 只檢查剪輯表，不寫時間線：

```sh
siftcut check ~/Footage/talk
```

```text
preflight: pass (exit code 0): 64 segments from 4 files, every one bound.
verify stills: no preview.mp4 there yet; `siftcut export --verify-stills` makes it and checks it.
```

```sh
siftcut export ~/Footage/talk --verify-stills
```

```text
warning [cut_check] 2 of 40 cuts may clip speech (1 in sound, 1 closer than the fade). They are listed in decisions.md under "Cut check".
verify stills: ~/siftcut-home/projects/talk-52af3776/export/verify-stills.jpg
  Decoding: every video frame decoded.
  Frames: 3579, as the timeline has.
  Sound: -18.9 LUFS, true peak -1.2 dBTP.
  Stills picked by a machine do not replace watching and listening to the whole cut.
preflight: pass (exit code 0): 64 segments from 4 files, every one bound.
```

這條 2 分 23 秒的粗剪花了 3 分 15 秒，大部分時間在做預覽。`--no-preview` 可以跳過預覽；`--verify-stills`
可加可不加。

`export` 和 `check` 的**結束代碼**：`0` 每一段都對得上檔案和有效範圍；`2` 是還有缺口的草稿，缺口列在
`preflight.json`；`1` 無法匯出。

## 5. `export/` 裡有什麼

| 檔案 | 用途 |
|---|---|
| `preview.mp4` | 先看這個。低畫質，不是成品 |
| `timeline.fcpxml` | DaVinci Resolve 和 Final Cut Pro |
| `timeline.xml` | Premiere Pro |
| `timeline.otio` | OpenTimelineIO；FCPXML 在 Resolve 裡有問題時才用 |
| `timeline-markers.edl` | 給 Resolve 的標記（每一段為什麼在那裡）；Resolve 不讀 FCPXML 裡的標記 |
| `rejects.*`、`rejects-markers.edl` | 所有被剔除的內容，另放一條時間線。沒有剔除任何東西時不會產生 |
| `decisions.md` | 每段素材、每句話：保留或剔除、理由、位置。先看「Cut check」和「To review」 |
| `subtitles.srt` | 口播粗剪的字幕 |
| `seams/` | 預覽裡每個剪接點的截圖 |
| `preflight.json` | 檢查結果 |
| `color-balance.ccc` / `.edl` | 混剪的色彩平衡（ASC CDL） |

詳細說明在 [export.md](export.md)。時間線指向你的原始檔；除了預覽之外，不會重新編碼任何東西。

## 6. 先讀 `decisions.md`

上面那條口播粗剪的內容：

```text
Every cut was measured against the clip's audio, after rounding to frames. 40 cuts; silence before speech: smallest 0 ms, median 230 ms.
**2 may clip speech** — listen to these first:

| In the cut | Clip | Cut | Problem |
| 0:34.8 | DJI_20250302131425_0149_D.MP4 | end of a piece | cuts into sound (a word or breath) |
```

先去聽這些時間點，再做別的。

## 7. 在剪輯軟體裡打開

`export` 自己會印出這些步驟，並帶上你這條時間線的影格率：

- **DaVinci Resolve：**用印出來的影格率（這裡是 25.000 fps）建新專案，File → Import → Timeline →
  `timeline.fcpxml`。要加標記，在媒體池對時間線按右鍵：Timelines → Import → Timeline Markers from EDL →
  `timeline-markers.edl`。在裝了 Resolve 的 Mac 上，`export` 還會在 Resolve 的選單裡加一個一鍵匯入：
  Workspace → Scripts → **SiftCut import \<資料夾名\>-\<編號\>**（素材資料夾的名稱後面帶 8 位編號；見 [export.md](export.md)）。
- **Final Cut Pro：**File → Import → XML → `timeline.fcpxml`。
- **Premiere Pro：**File → Import → `timeline.xml`。**還沒有在 Premiere 裡試過。**如果你試了，請回報結果：
  <https://github.com/ouyowu/siftcut/issues>，「Editor import report」。

## 8. 接上 AI 用戶端（MCP）

伺服器就是加上 `--mcp` 啟動的 SiftCut 本身，走 stdio。下面每條指令裡，把 `<repo>` 換成你的 `siftcut` 資料夾的
完整路徑（`~` 不會被展開）。2026-12-27 這樣啟動時，它回報自己是 `siftcut` 和版本號、有 16 個工具，
`get_project` 也回傳了上面那個專案的 brief 和素材清單。

**Claude Code**（用 2.1.358 試過）：

```sh
claude mcp add --scope user siftcut -- <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

```text
Added stdio MCP server siftcut with command: <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp to user config
```

重新啟動 Claude Code，輸入 `/mcp` 確認已連上。

**Codex CLI**（用 codex-cli 0.178.0 試過）：

```sh
codex mcp add siftcut -- <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

```text
Added global MCP server 'siftcut'.
```

它會寫進 `~/.codex/config.toml`；`codex mcp list` 顯示為 `enabled`：

```toml
[mcp_servers.siftcut]
command = "<repo>/node_modules/.bin/tsx"
args = ["<repo>/packages/cli/src/index.ts", "--mcp"]
```

**Gemini CLI**（用 0.73.0 試過）：

```sh
gemini mcp add --scope user siftcut <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

`--scope user` 寫進 `~/.gemini/settings.json`（所有資料夾都能用）；不加的話會寫進目前資料夾的
`.gemini/settings.json`，而 Gemini 在不信任的資料夾裡會拒絕
（「Cannot modify settings in an untrusted workspace」）。它寫入的內容：

```json
{
  "mcpServers": {
    "siftcut": {
      "command": "<repo>/node_modules/.bin/tsx",
      "args": ["<repo>/packages/cli/src/index.ts", "--mcp"]
    }
  }
}
```

重新啟動 Gemini CLI，輸入 `/mcp` 確認。寫本頁時，這條指令是在一個暫時資料夾裡用專案範圍跑的，上面就是它寫出的
內容；`--scope user` 的寫法沒有實際跑，以免改到真正的設定。

三個用戶端都只做到：註冊指令跑過，並用同一條啟動指令手動啟動伺服器、查詢過。**本頁沒有在任何一個用戶端裡
從頭到尾導演一條粗剪。**更新 SiftCut 之後要重新連接伺服器（或重新啟動用戶端）：正在執行的伺服器還是舊的工具。

接下來：先跑 `siftcut scan`、`brief`、`transcribe`，再對用戶端說：「用 siftcut 幫 /完整/路徑/素材資料夾
做一條粗剪。」

## 9. 常見錯誤

不是錯誤訊息、而是疑問的那一類（第一次執行像卡住、轉錄很慢、Resolve 裡的顏色、隱私）：
[faq.zh-TW.md](faq.zh-TW.md)。

下面這些都是寫本頁時故意弄出來的。

| 你看到 | 原因 | 怎麼辦 |
|---|---|---|
| `--preset is required when not running interactively (best match: explainer).` | 在沒有人能回答的地方（腳本、代理）跑了 `brief` | 加 `--preset <id>`；`siftcut presets` 會列出全部 |
| `missing subject: Where / what this vlog is about  (--set subject=...)` | 這個配方有必填欄位 | 照它寫的加 `--set`，每個欄位一次 |
| `error: No edit_brief.json in …: run `siftcut brief` first.` | 還沒 `brief` 就跑 `plan` | 先跑 `brief` |
| `error: …/cut_plan.json already exists and may have been edited by hand. Use --force to replace it (the old one is saved as cut_plan.backup.json).` | 已經有一份剪輯表；SiftCut 不會默默覆蓋它 | 留著它，或用 `plan --force` |
| `verify stills: no preview.mp4 there yet` | 還沒匯出過就跑 `check` | `siftcut export --verify-stills` |
| `warning [cut_check] 2 of 40 cuts may clip speech` | 有剪接點落在聲音上 | 去聽 `decisions.md` 裡「Cut check」列的時間點；在審片頁把那個停頓調長 |
| `scan` 裡某段素材旁邊出現 `REJECT:misfire no-audio` | 不到一秒的誤觸錄影 | 不用處理：只是標記，沒有刪除，會放在 rejects 時間線上 |
| 第一次執行像是卡住 | 正在下載模型，沒有進度顯示 | 等它；每個模型只會發生一次 |
| Gemini：`Cannot modify settings in an untrusted workspace` | 在不信任的資料夾裡用了專案範圍 | 改用 `--scope user` |

## 10. 其他指令實際跑的結果

2026-12-27 在同樣的 33 段素材上跑的（接在第 3 節的混剪之後），版本是提交 `441eea0`。結束代碼全部是 0。

| 指令 | 耗時 | 寫了什麼、印了什麼 |
|---|---|---|
| `siftcut montage ~/Footage/trip --length 30 --aspect 9:16 --force` | 17 秒（含下載 41 MB） | `11 shots from 8 clips (of 60 usable shots), 30.0 s`；原本的剪輯表另存成 `cut_plan.backup.json` |
| `siftcut export ~/Footage/trip`（上面那條直式） | 15 秒 | 2160x3840 的時間線、`preflight: pass`、同樣的 13 個檔案、720x1280 的 `preview.mp4` |
| `siftcut find ~/Footage/trip "food on a table"` | 2 秒 | 十個時間點，最符合的排最前，格式是「分數　素材　時間」（例如 `0.297  DJI_20250301145421_0065_D  1:02.0`） |
| `siftcut find ~/Footage/trip 美食`（標籤的中文名稱） | 1 秒 | 同樣格式的清單 |
| `siftcut tag ~/Footage/phone`（三段 iPhone 素材） | 2 秒 | 每段一行（`IMG_1392  talking to camera, close-up`）、`content.json` |
| `siftcut organize ~/Footage/trip` | 4 秒 | 給 Final Cut Pro 的 `organize.fcpxml`，並列出每個關鍵字底下有幾分鐘（`wide 6.2 min`、`food 2.5 min`、每天一項）；`33 clips; rejected 3.8 min, favourite 0.8 min (what the cut uses)` |
| `siftcut color detect ~/Footage/trip` | 49 秒 | 每段一行（`DJI OsmoPocket3  Standard (Rec.709, not log)  (looks standard)`）、`color.json` |
| `siftcut color balance ~/Footage/trip` | 44 秒 | 每個鏡頭的增益、`balance.json`、`color/luts/balanced/` 裡每個鏡頭一個 LUT |
| `siftcut catalog ~/Footage/trip` | 37 秒 | `33 clips, 18 minutes, 2 contact sheets`（在 `series/sheets`）、`series/catalog.json` |
| `siftcut catalog ~/Footage/trip -l zh` | 87 秒（含下載 563 MB） | 同上，每段素材旁邊多了開頭說的話 |
| `siftcut scan <資料夾> --fix-vfr` | 一段 6 秒的素材 2 秒 | 見下面 |

**可變影格率。**掃描了 12 段真實的 iPhone 素材（1080x1920、60 fps）：沒有一段被標記，所以 `--fix-vfr` 在那裡
沒有事可做，也沒有產生副本。它們的平均影格率和 60 有一點差距（59.98），但影格間隔不規則的比例不到 2 %，
SiftCut 的判斷標準就是這條線。為了示範這個選項，改用儲存庫裡產生的測試素材，不是真實素材。不加選項時：

```text
  ✓ clip4_vfr.mp4                   5.93s   30.000fps  VFR!
warning [vfr] clip4_vfr.mp4: Variable frame rate (r_frame_rate 30 != avg_frame_rate 1200/89; 38.0% irregular frame intervals). Re-run with --fix-vfr to make a CFR proxy.
```

加上 `--fix-vfr` 之後，那一行會顯示 `vfr→proxy`，工作資料夾的 `proxies/` 裡會多一個固定影格率的副本
（`clip4_vfr_cfr.mp4`）。原始檔不會被更動。

**`catalog -l zh` 印出的話要自己核對。**有一段其實沒有人說話的素材，印出來是同一個詞重複了幾十次。
那是 whisper 在雜音上編出來的字；目錄把它當成說過的話列了出來。

## 本頁沒有試過的事

- 把匯出的時間線匯入 DaVinci Resolve、Final Cut Pro 或 Premiere Pro。兩個 FCPXML / XML 檔只確認過是格式正確的
  XML。哪些匯入過、什麼時候匯入的，見 README 的 [Status](../README.md#status) 表；Premiere 從來沒有試過。
- Resolve 的一鍵匯入腳本（用 `SIFTCUT_RESOLVE=off` 關掉了，這樣不會在工作資料夾以外寫任何東西）。
- 把兩支預覽從頭到尾看一遍、聽一遍。
- 由 AI 用戶端從頭到尾導演一條粗剪。
- 看直式的預覽：每個鏡頭的主體在 9:16 畫面裡擺得好不好，沒有檢查。
- 在真實的可變影格率素材上用 `--fix-vfr`（手邊的手機素材沒有一段被標記）。
- 把 `organize.fcpxml` 匯入 Final Cut Pro，或在剪輯軟體裡套上色彩平衡的 LUT。
- `--lang zh`、`--taiwan`、`--like`、`siftcut series`、`color apply`、`compare`、`takes`、有真實經驗規則時的 `lessons`。
- 英文語音、Linux 或 Windows 上的任何一步、沒裝工具的 Mac（Homebrew、ffmpeg、whisper.cpp 是事先裝好的；模型則是從零開始下載的）。
