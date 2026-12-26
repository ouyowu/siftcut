# Getting started: from nothing to your first rough cut

Two routes, both ending in a timeline you open in your editor:

- **A montage cut to a song**: one command (`go --music`).
- **A talking video**: `scan` → `brief` → `transcribe` → a cut (by rules, or with your AI client as director) →
  `review` → `export`.

Every command on this page was run on 2026-12-27 on an Apple M5 Pro, on real 4K travel footage (33 clips, 8.8 GB, DJI,
Mandarin speech), at commit `e3e66e4`. The output shown is what the command printed, with the folder paths shortened to
`~/Footage/…` and `~/siftcut-home/…`. The Mac was busy with other work during these runs, so read the times as "no
faster than"; nothing was timed on another machine. What was **not** tried that day is listed
[at the end](#what-this-page-did-not-try).

中文（繁體）：[getting-started.zh-TW.md](getting-started.zh-TW.md)

## 1. Install

SiftCut is not on npm yet; it runs from its source. On a Mac, in Terminal (the first line needs
[Homebrew](https://brew.sh); `whisper-cpp` is only needed for speech):

```sh
brew install git node pnpm ffmpeg whisper-cpp
git clone https://github.com/ouyowu/siftcut
cd siftcut
pnpm install
pnpm siftcut doctor
```

`pnpm install` ends with a warning about ignored build scripts (esbuild, onnxruntime-node, protobufjs). Leave it:
SiftCut runs without them.

Inside the folder every command is `pnpm siftcut …`. To type just `siftcut …` from anywhere, as the rest of this page
does, add an alias once (see the README's [Install](../README.md#install)).

On Linux the first line is yours to replace: Node.js 20+, pnpm and ffmpeg from your own package manager, and for
speech `./scripts/install-whisper.sh` (it needs `cmake`, a C++ compiler, `curl` and `tar`, and afterwards
`whisper-cli` on your `PATH` or in `SIFTCUT_WHISPER`). Nothing on this page was run on Linux; what the automated tests
cover there is in the README's [Status](../README.md#status).

## 2. Check the tools: `doctor`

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

The last two lines say where files go. By default the analysis goes into a `.siftcut` folder inside your footage
folder. To keep everything out of it, make a folder and name it in `SIFTCUT_HOME` before you start (this page did):

```sh
mkdir -p ~/siftcut-home
export SIFTCUT_HOME=~/siftcut-home
```

Your footage is only ever read. The models are downloaded once, on first use, with no progress bar: see
[the first run](#the-first-run-downloads-the-models) below.

## 3. Route A: a montage in one command

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
```

It runs six steps and prints a heading for each. From the run on 33 clips:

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

It then lists the files it wrote and how to open them (section 7). This run took **4 minutes 20 seconds** from start
to finish and wrote a 60-second `preview.mp4` (12 MB).

- `--aspect 9:16` makes a vertical cut ([section 10](#10-more-commands-as-run)); `--lang zh` prints the messages in
  Chinese (not run for this page).
- Run it again any time: the scan, tags and beat data are reused, and an existing `cut_plan.json` is kept.

### The first run downloads the models

The same command was run again with `SIFTCUT_HOME` pointing at a new, empty folder, so nothing was there yet. It
ended with exit code 0 after 4 minutes 22 seconds, the same as with the models in place: on this connection the
downloads took seconds. What you see while they come in is one line per step and then nothing until the step goes on:

```text
[2/6] What each shot shows (local AI; tagged clips are reused)
Tagging what each shot shows, on this computer (first downloading models, about 250 MB, once; no progress is shown)…
[3/6] The songs' beats
Downloading the beat model (10 MB) to ~/siftcut-home/models ...
```

On a slow connection that silence can last minutes; it is not stuck. What arrived, as measured on disk afterwards:

| When | Downloaded | Size on disk |
|---|---|---|
| a landscape montage (`go --music`) | CLIP (what a shot shows, 162 MB), the model that tells which way up a picture is (81 MB), the beat model (10 MB) | 252 MB in all |
| a vertical or square montage (`--aspect 9:16`) | the model that finds each shot's subject; the message says "~43 MB, once" | 41 MB more |
| Mandarin speech (`-l zh` / `--language zh`) | whisper `large-v3-turbo-q5_0` (574 MB file) and the voice detector (2 MB) | 563 MB more |

English speech (`base.en`) was not downloaded for this page. Afterwards SiftCut runs offline.

## 4. Route B: a talking video, step by step

`siftcut go ~/Footage/talk` does all of this in one go and asks the brief's questions in the terminal (add `-l zh`
when the speech is Mandarin; `--lang zh` only changes the language of the messages). The steps
below are the same thing one at a time, which is also how a script or an AI agent has to do it (nobody answers
questions there). The example is four clips, 2 minutes 52 seconds of Mandarin.

### 4.1 Scan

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

33 seconds for the four clips. Phone footage with a variable frame rate: add `--fix-vfr`.

### 4.2 Brief

`siftcut presets` lists the edit recipes (explainer, commentary, review, interview, short-clip, narrated-vlog,
event-recap, selects). In a terminal, `siftcut brief ~/Footage/talk` asks which one and a few questions. Without a
terminal, name the preset and answer its fields with `--set`:

```sh
siftcut brief ~/Footage/talk --preset narrated-vlog --set subject="Tokyo food and a small hotel room" --set arc=chronological --yes
```

```text
Saved: ~/siftcut-home/projects/talk-52af3776/edit_brief.json
  preset narrated-vlog · pacing standard · length auto · 16:9 · order time
Next: siftcut transcribe, then siftcut plan or your AI director
```

### 4.3 Transcribe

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

52 seconds for 2 minutes 52 seconds of speech. English is the default (leave `--language` out). If a name comes out
wrong, run it again with `--vocab "Name One, Name Two"`.

### 4.4 Cut

**By rules, no AI:**

```sh
siftcut plan ~/Footage/talk
```

It prints every kept piece with its reason, then every pause it kept or shortened, and ends with:

```text
64 segments, 143.1s, 0 to review (?). ~/siftcut-home/projects/talk-52af3776/cut_plan.json
```

**With your AI client as the director:** register SiftCut in the client ([section 8](#8-connect-an-ai-client-mcp)),
then tell it: *"Use siftcut to make a rough cut of /full/path/to/Footage/talk."* It reads the brief, each clip's
transcript and contact sheet, and saves `cut_plan.json` through SiftCut's checks. What it sees and what it may write:
[mcp.md](mcp.md).

Either way the result is `cut_plan.json`, a plain file. `siftcut plan ~/Footage/talk --check` validates it after a
change by hand:

```text
preflight: pass (exit code 0): 64 segments from 4 files, every one bound.
cut_plan.json: 64 segments, 143.1s.
```

### 4.5 Review

```sh
siftcut review ~/Footage/talk
```

```text
Making small copies of the clips for the browser (only the first time; kept in the work folder)...
  review copies 4/4
Review page: http://127.0.0.1:4600/  (Ctrl+C to stop; every change is already saved to cut_plan.json)
```

The page opens in your browser: every line in cut order, keep / leave out / swap take / shorter or longer pause, undo,
and **Export timelines**. Only your computer can reach it. Add `--no-open` to keep the browser closed, `--port` for
another port. What each control does: [review.md](review.md).

### 4.6 Check, then export

`check` looks at the plan without writing a timeline:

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

3 minutes 15 seconds for this 2-minute-23-second cut, most of it the preview. `--no-preview` skips the preview;
`--verify-stills` is optional.

**Exit codes** of `export` and `check`: `0` every piece is bound to a file and a valid range; `2` a draft with open
gaps, listed in `preflight.json`; `1` cannot be exported.

## 5. What is in `export/`

| File | For |
|---|---|
| `preview.mp4` | Watch the rough cut first. Low quality, not a final render |
| `timeline.fcpxml` | DaVinci Resolve and Final Cut Pro |
| `timeline.xml` | Premiere Pro |
| `timeline.otio` | OpenTimelineIO, if the FCPXML gives trouble in Resolve |
| `timeline-markers.edl` | The markers (why each piece is there) for Resolve, which reads none from FCPXML |
| `rejects.*`, `rejects-markers.edl` | Everything left out, on a timeline of its own. Not written when nothing was dropped |
| `decisions.md` | Every clip and line: kept or dropped, why, where it sits. Read "Cut check" and "To review" first |
| `subtitles.srt` | A talking cut's subtitles |
| `seams/` | Every cut of the preview as pictures |
| `preflight.json` | The result of the check |
| `color-balance.ccc` / `.edl` | A montage's colour balance as ASC CDL |

All of it is described in [export.md](export.md). The timelines point at your original files; nothing is re-encoded
except the preview.

## 6. First thing to read: `decisions.md`

From the talking cut above:

```text
Every cut was measured against the clip's audio, after rounding to frames. 40 cuts; silence before speech: smallest 0 ms, median 230 ms.
**2 may clip speech** — listen to these first:

| In the cut | Clip | Cut | Problem |
| 0:34.8 | DJI_20250302131425_0149_D.MP4 | end of a piece | cuts into sound (a word or breath) |
```

Listen at those times before anything else.

## 7. Open it in your editor

`export` prints these steps itself, with your timeline's frame rate:

- **DaVinci Resolve:** new project at the frame rate printed (here 25.000 fps), File → Import → Timeline →
  `timeline.fcpxml`. For the markers, right-click the timeline in the Media Pool: Timelines → Import → Timeline
  Markers from EDL → `timeline-markers.edl`. On a Mac with Resolve installed, `export` also adds a one-click import to
  Resolve's menu: Workspace → Scripts → **SiftCut import \<folder\>-\<id\>** (the footage folder's name with an 8-character id after it; see [export.md](export.md)).
- **Final Cut Pro:** File → Import → XML → `timeline.fcpxml`.
- **Premiere Pro:** File → Import → `timeline.xml`. **Not tried in Premiere yet.** If you try it, please report how
  it went: <https://github.com/ouyowu/siftcut/issues>, "Editor import report".

## 8. Connect an AI client (MCP)

The server is SiftCut itself started with `--mcp`, over stdio. In every command below, put the full path of your
`siftcut` folder in place of `<repo>` (`~` is not expanded). Started this way on 2026-12-27 it answered as
`siftcut` with its version and 16 tools, and `get_project` returned the brief and clips of the project above.

**Claude Code** (tried with 2.1.358):

```sh
claude mcp add --scope user siftcut -- <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

```text
Added stdio MCP server siftcut with command: <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp to user config
```

Restart Claude Code and type `/mcp` to see that it is connected.

**Codex CLI** (tried with codex-cli 0.178.0):

```sh
codex mcp add siftcut -- <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

```text
Added global MCP server 'siftcut'.
```

It writes this to `~/.codex/config.toml`; `codex mcp list` shows it as `enabled`:

```toml
[mcp_servers.siftcut]
command = "<repo>/node_modules/.bin/tsx"
args = ["<repo>/packages/cli/src/index.ts", "--mcp"]
```

**Gemini CLI** (tried with 0.73.0):

```sh
gemini mcp add --scope user siftcut <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

`--scope user` writes to `~/.gemini/settings.json` (every folder); without it the entry goes into
`.gemini/settings.json` of the folder you are in, and Gemini refuses that in a folder it does not trust
("Cannot modify settings in an untrusted workspace"). The entry it writes:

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

Restart Gemini CLI and type `/mcp` to check. For this page the command was run with project scope in a scratch
folder, and the entry above is what it wrote; the `--scope user` form was not run, so as not to change a real
configuration.

For all three, the registration was run and the server was started and queried by hand with the same command. **A
whole cut directed from inside each client was not made for this page.** After updating SiftCut, reconnect the server
(or restart the client): a running server keeps the old tools.

Then: `siftcut scan`, `brief` and `transcribe` first, and ask the client: *"Use siftcut to make a rough cut of
/full/path/to/footage."*

## 9. Common errors

Questions rather than error messages (a first run that seems to hang, slow transcription, colours in Resolve,
privacy): [faq.md](faq.md).

These were all produced on purpose while writing this page.

| You see | Why | Do this |
|---|---|---|
| `--preset is required when not running interactively (best match: explainer).` | `brief` was run where nobody can answer (a script, an agent) | add `--preset <id>`; `siftcut presets` lists them |
| `missing subject: Where / what this vlog is about  (--set subject=...)` | the preset has a required field | add the `--set` it names, once per field |
| `error: No edit_brief.json in …: run `siftcut brief` first.` | `plan` before `brief` | run `brief` |
| `error: …/cut_plan.json already exists and may have been edited by hand. Use --force to replace it (the old one is saved as cut_plan.backup.json).` | a cut exists; SiftCut never replaces it silently | keep it, or `plan --force` |
| `verify stills: no preview.mp4 there yet` | `check` before any export | `siftcut export --verify-stills` |
| `warning [cut_check] 2 of 40 cuts may clip speech` | a cut lands on sound | listen at the times under "Cut check" in `decisions.md`; lengthen that pause on the review page |
| `REJECT:misfire no-audio` beside a clip in `scan` | a clip of a fraction of a second | nothing: it is marked, not deleted, and is on the rejects timeline |
| the first run seems to hang | a model is downloading, with no progress shown | wait; it happens once per model |
| Gemini: `Cannot modify settings in an untrusted workspace` | project scope in an untrusted folder | use `--scope user` |

## 10. More commands, as run

Run on 2026-12-27 on the same 33 clips, after the montage of section 3, at commit `441eea0`. All ended with exit
code 0.

| Command | Time | What it wrote or printed |
|---|---|---|
| `siftcut montage ~/Footage/trip --length 30 --aspect 9:16 --force` | 17 s (with the 41 MB download) | `11 shots from 8 clips (of 60 usable shots), 30.0 s`; the previous cut saved as `cut_plan.backup.json` |
| `siftcut export ~/Footage/trip` (that vertical cut) | 15 s | a 2160x3840 timeline, `preflight: pass`, the same 13 files, a 720x1280 `preview.mp4` |
| `siftcut find ~/Footage/trip "food on a table"` | 2 s | ten moments, best first, as `score  clip  time` (for example `0.297  DJI_20250301145421_0065_D  1:02.0`) |
| `siftcut find ~/Footage/trip 美食` (a tag's Chinese name) | 1 s | the same kind of list |
| `siftcut tag ~/Footage/phone` (three iPhone clips) | 2 s | one line per clip (`IMG_1392  talking to camera, close-up`), `content.json` |
| `siftcut organize ~/Footage/trip` | 4 s | `organize.fcpxml` for Final Cut Pro, and the minutes under each keyword (`wide 6.2 min`, `food 2.5 min`, a day each); `33 clips; rejected 3.8 min, favourite 0.8 min (what the cut uses)` |
| `siftcut color detect ~/Footage/trip` | 49 s | one line per clip (`DJI OsmoPocket3  Standard (Rec.709, not log)  (looks standard)`), `color.json` |
| `siftcut color balance ~/Footage/trip` | 44 s | each shot's gains, `balance.json`, one LUT per shot in `color/luts/balanced/` |
| `siftcut catalog ~/Footage/trip` | 37 s | `33 clips, 18 minutes, 2 contact sheets` in `series/sheets`, `series/catalog.json` |
| `siftcut catalog ~/Footage/trip -l zh` | 87 s (with the 563 MB download) | the same, with the first words of each clip beside it |
| `siftcut scan <folder> --fix-vfr` | 2 s for one 6-second clip | see below |

**Variable frame rate.** Twelve real iPhone clips (1080x1920, 60 fps) were scanned: none was flagged, so `--fix-vfr`
had nothing to do there and made no copies. Their average frame rate differs slightly from 60 (59.98), but fewer
than 2 % of their frame intervals are irregular, which is where SiftCut draws the line. To show the option at work,
the repository's generated test clip was used, not real footage. Without the option:

```text
  ✓ clip4_vfr.mp4                   5.93s   30.000fps  VFR!
warning [vfr] clip4_vfr.mp4: Variable frame rate (r_frame_rate 30 != avg_frame_rate 1200/89; 38.0% irregular frame intervals). Re-run with --fix-vfr to make a CFR proxy.
```

With `--fix-vfr` the line reads `vfr→proxy`, and a constant-frame-rate copy (`clip4_vfr_cfr.mp4`) is in the work
folder's `proxies/`. The original is not changed.

**In `catalog -l zh`, check the words.** One clip without real speech came out as the same phrase repeated dozens of
times. That is whisper inventing words over noise; the catalogue showed it as said.

## What this page did not try

- Importing the exported timelines into DaVinci Resolve, Final Cut Pro or Premiere Pro. The two FCPXML / XML files
  were only checked to be well-formed XML. What has been imported, and when, is in the README's
  [Status](../README.md#status) table; Premiere has never been tried.
- The one-click Resolve import script (it was switched off with `SIFTCUT_RESOLVE=off` so nothing was written outside
  the work folder).
- Watching or listening to either preview from start to finish.
- A cut directed by an AI client from start to finish.
- Looking at the vertical preview: whether each shot's subject is well placed in the 9:16 frame was not checked.
- `--fix-vfr` on real variable-frame-rate footage (none of the phone clips at hand was flagged).
- Importing `organize.fcpxml` into Final Cut Pro, or putting the balance LUTs on in an editor.
- `--lang zh`, `--taiwan`, `--like`, `siftcut series`, `color apply`, `compare`, `takes`, `lessons` with real lessons.
- English speech, anything on Linux or Windows, a Mac without the tools (Homebrew, ffmpeg and whisper.cpp were already installed;
  the model downloads were tried from nothing).
