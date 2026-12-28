# 快速上手：從零到第一支粗剪

兩條路線，最後都會得到一條可以在剪輯軟體裡打開的時間軸：

- **配樂混剪**（第 1–3 節，接著看第 7 節）：一行指令。聲音是那首歌，素材自己的聲音不會放進去。沒用過終端機的人請從這裡開始。
- **對著鏡頭說話的影片**（第 4 節）：一行指令，過程中會問你幾個問題；也可以拆成一步一步做。想把你對著鏡頭講的話留在片子裡，就走這一條。

本頁的 `~` 代表你的個人資料夾（`/Users/<你的名字>`）。頁面上的每條指令都用真實素材跑過；什麼時候跑的、用什麼素材、
哪些沒試過，寫在[最後](#本頁沒有試過的事)。

English: [getting-started.md](getting-started.md)

## 五步完成第一次使用（macOS）

需要先有 [Homebrew](https://brew.sh)；沒用過終端機，請從[第 1 節](#1-安裝只做一次)開始。

1. **安裝。** 一次貼一行。SiftCut 約佔 490 MB。
   ```sh
   brew install node ffmpeg whisper-cpp
   npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.16/siftcut-0.1.16.tgz
   ```
2. **檢查：**`siftcut doctor`。每個工具前面都是 `ok` 就行；少了哪個，就再跑一次第 1 步的第一行。
3. **剪。** 第一次還會下載需要的模型，並顯示下載到哪裡。模型留在
   `~/.cache/siftcut/models`，只下載這一次。中途停了，先看它最後印出的幾行，再查[常見錯誤](#9-常見錯誤)。
   - 旅行素材配一首歌（模型約 250 MB）：`siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60`
   - 說話的影片：`siftcut go ~/Footage/talk -l zh`（英文不用加 `-l zh`）。它會先問幾個問題，再打開預覽確認頁；
     在那一頁按 **Export timelines**。

   看到 `Everything is in …/export` 就是成功。`preflight: draft` 不是錯誤：素材不夠你要的長度，但粗剪還是做好了。
4. **看**那個資料夾裡的 `preview.mp4`。它在素材資料夾的 `.siftcut` 裡，Finder 預設隱藏，按 ⌘ + Shift + . 就會出現。
5. **打開時間軸。** Resolve：Workspace → Scripts → **SiftCut import …**。Final Cut Pro：File → Import → XML →
   `timeline.fcpxml`。應該會看到你的素材排在一條可以編輯的時間軸上。

卡住了？看[常見錯誤](#9-常見錯誤)，或[告訴我們卡在哪一步](https://github.com/ouyowu/siftcut/issues/new/choose)。
哪些試過、用哪個剪輯軟體試的：[tested.md](tested.md)。

## 1. 安裝（只做一次）

SiftCut 目前還沒有安裝檔，要在 Mac 內建的「終端機」裡安裝一次。

1. 打開終端機：按 ⌘ + 空白鍵，輸入 `Terminal`（或「終端機」），按 Return。
2. 如果這台 Mac 從來沒裝過 **Homebrew**（用來安裝其他工具的工具）：打開 [brew.sh](https://brew.sh)，複製網頁上那一行
   安裝指令，貼進終端機後按 Return。過程中可能會要你輸入 Mac 的密碼；輸入時畫面上不會顯示任何字，打完按 Return 就好。
   畫面不再跑字、又出現以 `%` 結尾的那一行，就表示這一行跑完了。如果 Homebrew 最後顯示「Next steps」和幾條指令，也把那幾條貼上執行。
**最省事的裝法**是裝打包好的套件，只有三行。**一行一行**貼上，每貼一行按一次 Return，等它跑完再貼下一行
（`whisper-cpp` 只有處理有人說話的影片時才需要）：

```sh
brew install node ffmpeg whisper-cpp
npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.16/siftcut-0.1.16.tgz
siftcut doctor
```

這樣就裝好了：之後在任何終端機視窗都能直接打 `siftcut`，第 3、4 步可以跳過，直接看第 2 節。以後要更新，把第二行網址裡
兩處版本號換成新的，再貼一次。目前只在 macOS 上、用 Node 22 這樣裝過（不到十秒，約佔 490 MB）。2026-12-27 也用 Homebrew 當時給的 Node（Node 26）裝過，並用產生的測試素材跑過一次配樂混剪；真實素材、說話內容的轉錄、預覽確認頁、第一次下載模型，都還沒在 Node 26 上跑過。

**或者從原始碼安裝**（第 3、4 步；想跟上最新修改，或想自己改程式）：

3. 把下面的指令**一行一行**貼上，每貼一行按一次 Return，等它跑完再貼下一行：

```sh
brew install git node pnpm ffmpeg whisper-cpp
git clone https://github.com/ouyowu/siftcut
cd siftcut
pnpm install
pnpm siftcut doctor
```

`pnpm install` 結尾會出現一段警告，說有建置腳本被略過（esbuild、onnxruntime-node、protobufjs）。這不是錯誤：SiftCut
不需要那些腳本。

4. 只有從原始碼安裝才要做（用套件裝的話 `siftcut` 已經能用，貼這兩行反而會弄壞它）。留在同一個視窗，再貼下面這兩行。之後在任何終端機視窗都可以直接打 `siftcut`，本頁後面都這樣寫
   （這兩行適用於 Mac 預設的 zsh；如果你用的是 bash，把 `~/.zshrc` 換成 `~/.bashrc`）：

```sh
echo "alias siftcut='\"$PWD/node_modules/.bin/tsx\" \"$PWD/packages/cli/src/index.ts\"'" >> ~/.zshrc
source ~/.zshrc
```

沒做第 4 步的話，下一條指令會回覆 `command not found: siftcut`；在 `siftcut` 資料夾裡，隨時可以改打 `pnpm siftcut …`。

在 Linux 上，第一行要換成你自己的安裝方式：用系統的套件管理工具安裝 Node.js 20+、pnpm 和 ffmpeg；要處理語音時再執行
`./scripts/install-whisper.sh`（需要先有 `cmake`、C++ 編譯器、`curl`、`tar`，編譯完要把 `whisper-cli` 加進 `PATH`
或設定在 `SIFTCUT_WHISPER`）。本頁的內容沒有任何一項在 Linux 上跑過；自動測試在 Linux 上涵蓋了什麼，見 README 的
[哪些試過、哪些還沒](tested.md#on-real-footage)（英文）。

## 2. 檢查工具，決定檔案放哪裡：`doctor`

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

看到三行 `ok` 就可以開始了；`whisper` 只有處理有人說話的影片才需要，只做配樂混剪的話少了它也能用。最後兩行是 SiftCut 寫入檔案的位置。
還沒設定工作資料夾（見下面）之前，這兩行會是 `models: ~/.cache/siftcut/models` 和 `analysis: <footage folder>/.siftcut`。SiftCut 只會讀取你的素材，不會修改或刪除原始檔。

- **什麼都不設定的話**，分析結果和匯出的檔案會放在素材資料夾裡一個叫 `.siftcut` 的資料夾。Finder 預設不顯示以「.」
  開頭的名稱：在 Finder 裡按 ⌘ + Shift + .（句點）就看得到。
- **想讓素材資料夾保持乾淨**（本頁就是這樣做的），另外建一個工作資料夾，並讓這個設定一直有效：

```sh
mkdir -p ~/siftcut-home
echo 'export SIFTCUT_HOME=~/siftcut-home' >> ~/.zshrc
source ~/.zshrc
```

這三行成功時都不會顯示任何字。再跑一次 `siftcut doctor`：最後兩行現在會指向 `~/siftcut-home`。

模型在第一次用到時下載一次，每個都會說明大小並顯示下載到哪裡：見下面的
[第一次執行會下載模型](#第一次執行會下載模型)。

## 3. 路線 A：一行指令做混剪

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
```

把兩個路徑換成你自己的素材資料夾和歌曲。`go` 只會讀這個資料夾裡直接放著的素材，不會讀它裡面的子資料夾。最省事的做法：先打 `siftcut go `（後面有一個空格），把資料夾從 Finder 拖進
終端機視窗，再打 ` --music `，把歌曲檔拖進來，最後打 ` --length 60` 並按 Return。用拖的，路徑會自動寫好，有空格也沒關係。
自己手打的話，有空格的路徑要用引號包起來，否則會出現 `error: too many arguments`。

它會跑六個步驟，每一步顯示一個標題。以下摘自 33 段素材那次：

```text
[1/6] Scanning the footage (unchanged clips are reused)
  ✗ DJI_20250302125915_0148_D.MP4    0.43s   29.970fps  REJECT:misfire no-audio
32/33 clips are candidates (0 reused from cache). ✗ means excluded. Originals unchanged.
[2/6] What each shot shows (local AI; tagged clips are reused)
Shot tags are Beta. Quality flags are Experimental. Check the picture before discarding a shot.
33 clips; 27 stretches look unusable (misfire, out of focus, too dark, not upright…): marked only, nothing removed.
[3/6] The songs' beats
1. 02_TravelVlog_beats.mp3: 2:02.6, 94.01 BPM, 193 beats. The loudest beats start at 0:00.0.
2:02.6 analysed in order. Beat data saved. Cut plan unchanged. Keep the original audio files in place.
[4/6] Montage
23 shots from 17 clips (of 60 usable shots), 60.0 s, cut on the beats of 1 song (94.01 BPM).
[5/6] Colour: each clip's camera profile, then exposure and colour evened out
[6/6] Timelines for Resolve / Premiere / Final Cut, and a preview
3840x2160, 23.976 fps, 60.0s, 23 pieces, 0 to review
Everything is in ~/siftcut-home/projects/set-small-278d7a81/export
  preflight.json, timeline.fcpxml, timeline.otio, timeline.xml, timeline-markers.edl, rejects.fcpxml, rejects.otio, rejects.xml, rejects-markers.edl, decisions.md, color-balance.ccc, color-balance.edl, preview.mp4
preflight: pass (exit code 0): 23 pieces from 17 clips, each one found in its clip.

Next:
  Watch preview.mp4. See decisions.md for the choices and what to check.
  DaVinci Resolve: new project at 23.976 fps, File > Import > Timeline > timeline.fcpxml. For the markers, right-click the timeline in the Media Pool: Timelines > Import > Timeline Markers from EDL > timeline-markers.edl.
```

以上是節錄：實際輸出每段素材各有一行，每一步還有一行進度，資料夾的路徑會從 `/Users/…` 開始完整寫出。這次執行用的是 0.1.3；最後三行照 0.1.9 現在顯示的樣子寫。
開頭有 `✗` 的那一行是沒被選用的素材，這裡是一段半秒鐘的誤觸錄影；檔案本身沒有被動到。
`preflight: pass … each one found in its clip` 的意思是：粗剪裡的每一段都對應到一個存在的檔案，而且時間範圍在那個檔案之內。

素材不夠填滿你要的長度時，最後幾行會不一樣。以下來自三段各 8 秒的生成素材加上 `--length 60`：

```text
1280x720, 30.000 fps, 5.5s, 2 pieces, 0 to review
preflight: draft (exit code 2): 1 gap open in cut_plan.json; nothing was made up to close them.
Your cut is ready: 5.5 s (you asked for 60 s; the footage is too short to fill it without repeating a shot). Watch …/preview.mp4.
preflight: draft, exit code 2 [short_of_target]
```

時間軸和 `preview.mp4` 照樣會寫好，檔案清單也照常列出。這裡的「gap」指的是結尾少掉的長度，不是時間軸中間有空洞：時間軸只是比較短。指令會以結束代碼 2 收尾；用 `pnpm siftcut` 執行時，最後一行是
`ELIFECYCLE Command failed with exit code 2.`。這不是程式出錯：先看預覽，再加素材，或把 `--length` 改短。

接著它會說所有檔案在哪個資料夾、列出裡面的檔名，以及打開的方法。想在 Finder 裡看到這些檔案：從那一行複製 `export`
資料夾的路徑，放在引號裡交給 `open`，例如 `open "/Users/you/siftcut-home/projects/trip-1a2b3c4d/export"`。
先看 `preview.mp4`，再到[第 7 節](#7-在剪輯軟體裡打開)把時間軸放進剪輯軟體。同一條指令在 0.1.1 上計時，從頭到尾花了 **4 分 20 秒**（上面的輸出來自 0.1.3，那一次沒有計時），寫出一支 60 秒的
`preview.mp4`（12 MB）。

- `--aspect 9:16` 做直式（[第 10 節](#10-其他指令實際跑的結果)）；`--lang zh` 讓訊息用中文顯示（本頁沒有跑）。
- 隨時可以再跑一次：掃描、標籤、節拍資料會重複使用，已有的 `cut_plan.json` 會保留。

### 第一次執行會下載模型

同一條指令又跑了一次，這次把 `SIFTCUT_HOME` 指到一個全新的空資料夾，裡面什麼都沒有。結果結束代碼 0，
花了 4 分 22 秒，和模型已經在的時候一樣：在這條網路上，下載只花了幾秒。那次是 0.1.9 之前跑的，當時下載中什麼都不顯示。從 0.1.9 起，
每次下載都會說明是什麼模型、有多大、下載到哪裡（在終端機裡百分比會在同一行更新；在記錄檔或 AI 工具裡每十秒一行）：

```text
[2/6] What each shot shows (local AI; tagged clips are reused)
Downloading the image model (156 MB, only this once) to ~/siftcut-home/models
  79 of 156 MB (51%)
Downloaded the image model (156 MB).
[3/6] The songs' beats
Downloading the beat model (10 MB, only this once) to ~/siftcut-home/models
Downloaded the beat model (10 MB).
```

上面幾行是用 0.1.9 的兩次真實下載拼起來的（節拍模型，以及下載到空資料夾的畫面模型）；完整的第一次執行沒有重跑。下載了什麼（事後在磁碟上量的）：

| 什麼時候 | 下載了什麼 | 磁碟上的大小 |
|---|---|---|
| 橫式混剪（`go --music`） | CLIP（鏡頭拍的是什麼，156 MB）、判斷畫面有沒有擺正的模型（81 MB）、節拍模型（10 MB） | 共 247 MB |
| 直式或方形混剪（`--aspect 9:16`） | 找出每個鏡頭主體的模型；訊息寫「43 MB, only this once」 | 再多 43 MB |
| 中文語音（`-l zh` / `--language zh`） | whisper `large-v3-turbo-q5_0`（574 MB；以 1,024 為單位計算的工具會顯示 547）和人聲偵測模型（2 MB） | 再多約 575 MB |

英文語音（`base.en`）本頁沒有下載。下載完之後，SiftCut 可以離線執行。

## 4. 路線 B：對著鏡頭說話的影片

**最快的做法：一行指令。**影片裡講中文時加上 `-l zh`（`--lang zh` 是另一回事，它只改變訊息的語言）：

```sh
siftcut go ~/Footage/talk -l zh
```

它會先掃描，再問你這是哪一種影片，以及幾個相關的問題。輸入選項的編號後按 Return；有預設值的題目直接按 Return 就會
採用預設值。以下摘自四段素材那次：

```text
[2/5] Edit brief
Your footage: 4 clips, 2.9 min, speech 72%
Pick a type [1]: 6
Where / what this vlog is about (required)
> Tokyo food and a small room
Story shape (required)
  1. The day/trip in order
  2. Answering one question
  3. Best moments first
> 1
[3/5] Transcribing (spoken language zh, change with --language)
[4/5] Rough cut
  64 pieces, 143 s, 0 to check. Made by rules; to let your AI client direct instead, see docs/mcp.md.
[5/5] Review page: go through the cut, then click Export timelines
```

最後它會在瀏覽器打開預覽確認頁（見 4.5）：在那裡檢查粗剪，再按 **Export timelines**。這個按鈕會寫出時間軸，
但不會產生 `preview.mp4`；頁面本身就是預覽。第一次打開前，它會先替素材做一份給瀏覽器用的小檔，素材多的話要等一陣子。
頁面開著的時候，終端機不能輸入新指令：匯出完之後，回到終端機按 Ctrl+C 把它停掉。

**完整的做法：同一件事拆成一步一步。**寫成腳本或交給 AI 工具執行時只能這樣做，因為沒有人在場回答問題。
如果一行指令已經夠用，可以直接跳到[第 5 節](#5-export-裡有什麼)。範例是四段素材，共 2 分 52 秒的中文口語。

### 4.1 掃描

```sh
siftcut scan ~/Footage/talk
```

```text
  ✓ DJI_20250302131425_0149_D.MP4   46.64s   25.000fps
  ✓ DJI_20250302135451_0152_D.MP4   69.52s   25.000fps  3-scenes
  ✓ DJI_20250302135611_0153_D.MP4   28.44s   25.000fps
  ✓ DJI_20250302172202_0159_D.MP4   27.52s   25.000fps

4/4 clips are candidates (0 reused from cache). ✗ means excluded. Originals unchanged.
manifest: ~/siftcut-home/projects/talk-52af3776/manifest.json
```

四段素材花了 33 秒。手機拍的可變影格率素材，加上 `--fix-vfr`。

### 4.2 剪輯簡報（Brief）

`siftcut presets` 會列出剪輯配方（explainer、commentary、review、interview、short-clip、narrated-vlog、
event-recap、selects）。在終端機裡，`siftcut brief ~/Footage/talk` 會問你選哪個，再問幾個問題。不在終端機裡時，
要指定配方，並用 `--set` 回答它的欄位：

```sh
siftcut brief ~/Footage/talk --preset narrated-vlog --set subject="Tokyo food and a small hotel room" --set arc=chronological --yes
```

```text
Saved: ~/siftcut-home/projects/talk-52af3776/edit_brief.json
  preset narrated-vlog · pacing standard · length auto · 16:9 · order time
Run siftcut transcribe "~/siftcut-home/projects/talk-52af3776/manifest.json", then siftcut plan "~/siftcut-home/projects/talk-52af3776/manifest.json" or ask your AI director to cut it.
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

### 4.4 產生剪輯表

**用規則，不用 AI：**

```sh
siftcut plan ~/Footage/talk
```

它會列出每一段保留的內容和理由，再列出每個保留或縮短的停頓，最後一行是：

```text
64 segments, 143.1s, 0 to review (?). ~/siftcut-home/projects/talk-52af3776/cut_plan.json
```

**讓你的 AI 工具當導演：**先把 SiftCut 註冊到你的 AI 工具（[第 8 節](#8-可略過接上-ai-工具mcp)），再對它說：
「用 siftcut 幫 /完整/路徑/Footage/talk 做一支粗剪。」它會讀 brief、每段素材的逐字稿和縮圖表，通過 SiftCut
的檢查後存成 `cut_plan.json`。它看得到什麼、能寫什麼，見 [mcp.md](mcp.md)。

兩種做法的結果都是 `cut_plan.json`，一個純文字檔。手動改過之後，用 `siftcut plan ~/Footage/talk --check` 檢查：

```text
preflight: pass (exit code 0): 64 pieces from 4 clips, each one found in its clip.
cut_plan.json: 64 segments, 143.1s.
```

### 4.5 確認與微調

```sh
siftcut review ~/Footage/talk
```

```text
Preparing browser copies in the work folder, reusing current copies...
  review copies 4/4
Review page: http://127.0.0.1:4600/  (Ctrl+C to stop; every change is already saved to cut_plan.json)
```

頁面會在瀏覽器打開：每一句依剪輯順序排列，可以保留、剔除、換另一次錄的、把停頓調短或調長、復原，還有
**Export timelines**（匯出時間軸）。只有你自己的電腦連得到這個頁面。加 `--no-open` 不自動開瀏覽器，
`--port` 換連接埠。每個按鈕的作用見 [review.md](review.md)。

### 4.6 先檢查，再匯出

`check` 只檢查剪輯表，不寫時間軸：

```sh
siftcut check ~/Footage/talk
```

```text
preflight: pass (exit code 0): 64 pieces from 4 clips, each one found in its clip.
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
preflight: pass (exit code 0): 64 pieces from 4 clips, each one found in its clip.
```

這條 2 分 23 秒的粗剪花了 3 分 15 秒，大部分時間在做預覽。`--no-preview` 可以跳過預覽；`--verify-stills`
可加可不加。

`export` 和 `check` 的**結束代碼**：`0` 每一段都對得上檔案和有效範圍；`2` 是還有缺口的草稿，缺口列在
`preflight.json`；`1` 無法匯出。

## 5. `export/` 裡有什麼

| 檔案 | 用途 |
|---|---|
| `preview.mp4` | 先看這個。低畫質，不是成品。第一次只要管它和 `timeline.fcpxml` 兩個就夠了 |
| `timeline.fcpxml` | DaVinci Resolve 和 Final Cut Pro |
| `timeline.xml` | Premiere Pro |
| `timeline.otio` | OpenTimelineIO；FCPXML 在 Resolve 裡有問題時才用 |
| `timeline-markers.edl` | 給 Resolve 的標記（每一段入選的原因）；Resolve 不讀 FCPXML 裡的標記 |
| `rejects.*`、`rejects-markers.edl` | 所有被剔除的內容，另放一條時間軸。沒有剔除任何東西時不會產生 |
| `decisions.md` | 每段素材、每句話：保留或剔除、理由、位置。先看「Cut check」和「To review」 |
| `subtitles.srt` | 談話影片粗剪的字幕 |
| `seams/` | 預覽裡每個剪接點的截圖 |
| `preflight.json` | 檢查結果 |
| `color-balance.ccc` / `.edl` | 混剪的色彩平衡（ASC CDL） |

詳細說明在 [export.md](export.md)。時間軸指向你的原始檔；除了預覽之外，不會重新編碼任何東西。

## 6. 先讀 `decisions.md`

上面那條談話影片粗剪的內容：

```text
Every cut was measured against the clip's audio, after rounding to frames. 40 cuts; silence before speech: smallest 0 ms, median 230 ms.
**2 may clip speech** — listen to these first:

| In the cut | Clip | Cut | Problem |
| 0:34.8 | DJI_20250302131425_0149_D.MP4 | end of a piece | cuts into sound (a word or breath) |
```

動手細剪之前，建議先跳到這些時間點聽一下。

## 7. 在剪輯軟體裡打開

`export` 跑完時會顯示這些步驟，並帶上這條時間軸的影格率：

時間軸指向的是你的原始檔，所以素材要留在原來的位置（外接硬碟也要接著），否則剪輯軟體會顯示素材離線。

- **Mac 上的 DaVinci Resolve，一鍵匯入：**在 Resolve 裡選 Workspace → Scripts → **SiftCut import
  \<資料夾名\>-\<編號\>**（素材資料夾的名稱後面帶 8 位編號）。它會建立新專案、匯入時間軸，並加上標記和素材需要的 LUT。
  已在免費版 Resolve（21.2.1）試過。它會先儲存你目前開著的專案；如果 Resolve 要你替專案命名而你按了取消，就不會匯入。
  詳見 [export.md](export.md)。rejects 時間軸不在這一鍵裡：需要時再手動匯入 `rejects.fcpxml`。
  匯入後 HLG 或 Log 素材看起來過曝或偏灰，見[常見問題第 6 題](faq.zh-TW.md)。
- **手動匯入 DaVinci Resolve**（Windows、Linux，或你比較習慣手動）：用終端機顯示的影格率（這裡是 25.000 fps）建新專案，
  File → Import → Timeline → `timeline.fcpxml`。要加標記，在 Media Pool（媒體池）對時間軸按右鍵：
  Timelines → Import → Timeline Markers from EDL → `timeline-markers.edl`。
- **Final Cut Pro：**File → Import → XML → `timeline.fcpxml`。
- **Premiere Pro：**File → Import → `timeline.xml`。**還沒有在 Premiere 裡試過。**如果你試了，請回報結果：
  <https://github.com/ouyowu/siftcut/issues>，「Editor import report」。

## 8. 可略過：接上 AI 工具（MCP）

**整節都可以跳過。**前面的功能都不需要它。這一節是給已經在終端機裡使用 AI 工具（Claude Code、Codex CLI、Gemini CLI）、
並且想讓它來挑鏡頭的人看的；這幾家公司的聊天網站做不到這件事。

伺服器就是加上 `--mcp` 啟動的 SiftCut 本身。**用套件裝的話**，電腦裡沒有 `siftcut` 資料夾：下面指令裡凡是
`<repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp`，都改寫成 `siftcut --mcp`
（Claude Code 就是 `claude mcp add --scope user siftcut -- siftcut --mcp`）。套件的伺服器手動啟動時回應相同；用這個寫法在 AI 工具裡註冊，還沒有實際試過。
**從原始碼裝的話**，把下面每條指令裡的 `<repo>` 換成你的 `siftcut` 資料夾的完整路徑：
在終端機裡 `cd` 進那個資料夾後輸入 `pwd` 就會顯示（要從 `/Users/…` 開始完整寫出，這裡不能用 `~` 簡寫）。2026-12-27 這樣啟動時，它回報自己是 `siftcut` 和版本號、有 16 個工具，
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

重新啟動 Gemini CLI，輸入 `/mcp` 確認。寫本頁時，這條指令是在一個暫存資料夾裡用專案範圍跑的，上面就是它寫出的
內容；`--scope user` 的寫法沒有實際跑，以免改到真正的設定。

這三款 AI 工具目前只驗證到：註冊指令可以執行，並用同一條啟動指令手動啟動伺服器、查詢過專案。**本頁還沒有在任何一款
工具裡從頭到尾完成一支由 AI 導演的粗剪。**更新 SiftCut 之後要重新連接伺服器（或重新啟動 AI 工具）：正在執行的伺服器還是舊的工具。

接下來：先跑 `siftcut scan`、`brief`、`transcribe`，再對 AI 工具說：「用 siftcut 幫 /完整/路徑/素材資料夾
做一支粗剪。」

## 9. 常見錯誤

不是錯誤訊息、而是疑問的那一類（第一次執行像卡住、轉錄很慢、Resolve 裡的顏色、隱私）：
[faq.zh-TW.md](faq.zh-TW.md)。

以下的錯誤訊息都是寫本頁時刻意觸發出來的。

| 你看到 | 原因 | 怎麼辦 |
|---|---|---|
| `command not found: siftcut` | 用套件裝的：`npm install -g` 那一行沒有跑完。從原始碼裝的：這個視窗裡還沒有第 1 節第 4 步設定的 `siftcut` 指令 | 套件：把 `npm install -g` 那一行再貼一次，看它最後幾行寫了什麼。原始碼：做第 4 步，或在 `siftcut` 資料夾裡改打 `pnpm siftcut …` |
| `error: too many arguments for 'scan'. Expected 1 argument but got 4.`（`go` 也一樣） | 資料夾路徑裡有空格，而且沒有用引號包起來 | 把資料夾拖進終端機，或用引號把路徑包起來 |
| `--preset is required when not running interactively. Brief unchanged. Recommended preset: explainer (siftcut presets lists them all). Replace each <…>, then run:` and a `siftcut brief …` command with every required field | 在沒辦法回答問題的環境（腳本、AI 工具）執行了 `brief` | 把印出來的指令裡每個 `<…>` 換成實際內容，再執行 |
| `missing subject: Where / what this vlog is about  (--set subject=...)` | 這個配方有必填欄位 | 照它寫的加 `--set`，每個欄位一次 |
| `error: No edit_brief.json in …. Cut plan unchanged. Run siftcut brief "…/manifest.json" first.` | 還沒 `brief` 就跑 `plan` | 先跑 `brief` |
| `error: …/cut_plan.json already exists. Your cut is unchanged. To replace it, run siftcut plan "…/manifest.json" --force (backs up the current cut to cut_plan.backup.json).` | 已經有一份剪輯表；SiftCut 不會默默覆蓋它 | 留著它，或用 `plan --force` |
| `verify stills: no preview.mp4 there yet` | 還沒匯出過就跑 `check` | `siftcut export --verify-stills` |
| `warning [cut_check] 2 of 40 cuts may clip speech` | 有剪接點落在聲音上 | 去聽 `decisions.md` 裡「Cut check」列的時間點；在預覽確認頁把那個停頓調長 |
| `scan` 裡某段素材旁邊出現 `REJECT:misfire no-audio` | 不到一秒的誤觸錄影 | 不用處理：只是標記，沒有刪除，會放在 rejects 時間軸上 |
| 第一次執行像是卡住 | 正在下載模型；從 0.1.9 起會有一行說明是哪個、下載到哪裡 | 等它；每個模型只會發生一次 |
| Gemini：`Cannot modify settings in an untrusted workspace` | 在不信任的資料夾裡用了專案範圍 | 改用 `--scope user` |

## 10. 其他指令實際跑的結果

2026-12-27 在同樣的 33 段素材上跑的（接在第 3 節的混剪之後），版本是提交 `441eea0`。結束代碼全部是 0。

| 指令 | 耗時 | 產生的檔案和畫面上顯示的內容 |
|---|---|---|
| `siftcut montage ~/Footage/trip --length 30 --aspect 9:16 --force` | 17 秒（含下載 43 MB） | `11 shots from 8 clips (of 60 usable shots), 30.0 s`；原本的剪輯表另存成 `cut_plan.backup.json` |
| `siftcut export ~/Footage/trip`（上面那條直式） | 15 秒 | 2160x3840 的時間軸、`preflight: pass`、和第 3 節同一組檔案、720x1280 的 `preview.mp4` |
| `siftcut find ~/Footage/trip "food on a table"` | 2 秒 | 十個時間點，最符合的排最前，格式是「分數　素材　時間」（例如 `0.297  DJI_20250301145421_0065_D  1:02.0`） |
| `siftcut find ~/Footage/trip 美食`（標籤的中文名稱） | 1 秒 | 同樣格式的清單 |
| `siftcut tag ~/Footage/phone`（三段 iPhone 素材） | 2 秒 | 每段一行（`IMG_1392  talking to camera, close-up`）、`content.json` |
| `siftcut organize ~/Footage/trip` | 4 秒 | 給 Final Cut Pro 的 `organize.fcpxml`，並列出每個關鍵字底下有幾分鐘（`wide 6.2 min`、`food 2.5 min`、每天一項）；`33 clips; rejected 3.8 min, favourite 0.8 min (what the cut uses)` |
| `siftcut color detect ~/Footage/trip` | 49 秒 | 每段一行（`DJI OsmoPocket3  Standard (Rec.709, not log)  (looks standard)`）、`color.json` |
| `siftcut color balance ~/Footage/trip` | 44 秒 | 每個鏡頭的增益、`balance.json`、`color/luts/balanced/` 裡每個鏡頭一個 LUT |
| `siftcut catalog ~/Footage/trip` | 37 秒 | `33 clips, 18 minutes, 2 contact sheets`（在 `series/sheets`）、`series/catalog.json` |
| `siftcut catalog ~/Footage/trip -l zh` | 87 秒（含下載約 575 MB） | 同上，每段素材旁邊多了開頭說的話 |
| `siftcut scan <資料夾> --fix-vfr` | 一段 6 秒的素材 2 秒 | 見下面 |

**可變影格率（VFR）：**掃描了 12 段真實的 iPhone 素材（1080x1920、60 fps），沒有任何一段被標記，所以加了 `--fix-vfr`
也沒有東西需要處理，沒有產生副本。它們的平均影格率和 60 有一點差距（59.98），但影格間隔不規則的比例不到 2%，
SiftCut 的判斷標準就是這條線。為了示範這個選項，改用專案內附的程式產生的測試素材，不是真實素材。不加選項時：

```text
  ✓ clip4_vfr.mp4                   5.93s   30.000fps  VFR!
warning [vfr] clip4_vfr.mp4: Variable frame rate (r_frame_rate 30 != avg_frame_rate 1200/89; 38.0% irregular frame intervals). Re-run with --fix-vfr to make a CFR proxy.
```

加上 `--fix-vfr` 之後，那一行會顯示 `vfr→proxy`，工作資料夾的 `proxies/` 裡會多一個固定影格率的副本
（`clip4_vfr_cfr.mp4`）。原始檔不會被更動。

**`catalog -l zh` 列出的文字要自己核對。**有一段其實沒有人說話的素材，列出來的是同一個詞重複了幾十次。
那是 whisper 把背景雜音誤認成語音所產生的文字；目錄把它當成說過的話列了出來。這是 0.1.2 之前看到的；0.1.2 起 `catalog` 會丟掉這種重複的文字，但之後沒有重跑過這一次，所以還是要自己核對。

## 本頁沒有試過的事

這一頁是怎麼寫出來的：每條指令都在 2026-12-27 於 Apple M5 Pro 上實際執行，素材是真實的 4K 旅行影片（33 段、8.8 GB、
DJI、中文口語），版本是 `e3e66e4`（第 3 到 9 節）和 `441eea0`（第 10 節）；別名、`SIFTCUT_HOME` 那幾行、有空格的路徑和
一行指令的談話影片，另外在 `7a026be` 重跑過。貼出的輸出就是指令顯示的內容，只把資料夾路徑縮寫成 `~/Footage/…` 和
`~/siftcut-home/…`。測試時這台 Mac 同時在執行其他工作，所以在閒置的電腦上，耗時應該不會比這裡寫的更長；沒有在其他電腦上計時。

沒有試過的：

- 把匯出的時間軸匯入 DaVinci Resolve、Final Cut Pro 或 Premiere Pro。兩個 FCPXML / XML 檔只確認過是格式正確的
  XML。哪些匯入過、什麼時候匯入的，見[實測紀錄](tested.md#on-real-footage)（英文）的表；Premiere 從來沒有試過。
- Resolve 的一鍵匯入腳本（用 `SIFTCUT_RESOLVE=off` 關掉了，這樣不會在工作資料夾以外寫任何東西）。
- 把兩支預覽從頭到尾看一遍、聽一遍。
- 由 AI 工具從頭到尾導演一支粗剪。
- 直式預覽的構圖：沒有檢查每個鏡頭的主體在 9:16 畫面裡的位置是否合適。
- 在真實的可變影格率素材上用 `--fix-vfr`（手邊的手機素材沒有一段被標記）。
- 把 `organize.fcpxml` 匯入 Final Cut Pro，或在剪輯軟體裡套上色彩平衡的 LUT。
- `--lang zh`、`--taiwan`、`--like`、`siftcut series`、`color apply`、`compare`、`takes`、有真實經驗規則時的 `lessons`。
- 英文語音、Linux 或 Windows 上的任何一步、沒裝工具的 Mac（Homebrew、ffmpeg、whisper.cpp 是事先裝好的；模型則是從零開始下載的）。
