# Questions people ask first

Every answer here comes from the program, its documentation or a run; where something has not been tried, it says so.
Step by step, with the output of each command: [getting-started.md](getting-started.md).
中文（繁體）：[faq.zh-TW.md](faq.zh-TW.md)

## 1. Installing: the warning, and `siftcut: command not found`

- SiftCut is not on the npm registry. Install the built package from the release page (three lines, needs Node.js 20
  or later), or run it from its source (five lines, also needs pnpm). Both are in the README's
  [Install](../README.md#install).
- `pnpm install` ends with "Ignored build scripts: esbuild, onnxruntime-node, protobufjs". Leave it. onnxruntime-node's
  script only fetches GPU (CUDA) libraries SiftCut does not use; the other two work without theirs.
- `siftcut: command not found`: if you installed the package, the `npm install -g` line did not finish; paste it again
  and read its last lines. If you installed from source, the command inside the folder is `pnpm siftcut …`; to type
  `siftcut` anywhere, add the alias from the README's Install section once.
- Linux: install Node.js 20+, pnpm and ffmpeg your own way. The test suite passes on that (Ubuntu, x64, Node 20) on
  every change, with the transcription tests and the test of the real tagging model skipped. For speech, run
  `./scripts/install-whisper.sh`: it builds whisper.cpp from source and needs `cmake`, a C++ compiler (`c++`), `curl`
  and `tar` installed first; if one is missing it stops with `Missing required tool: <tool>`. It ends by printing
  where it put `whisper-cli`: add that folder to your `PATH`, or set `SIFTCUT_WHISPER` to the file, or `doctor` will
  still say `MISSING`. **This script and transcription have not been run on Linux by anyone yet**; if you try, please
  say how it went.
- Windows: nothing has been tried there.

## 2. `siftcut doctor` says `MISSING`

- `ffmpeg` or `ffprobe` missing: both are required, and `doctor` ends with exit code 1. Install ffmpeg
  (`brew install ffmpeg`), or point to your own with `SIFTCUT_FFMPEG` and `SIFTCUT_FFPROBE`.
- `whisper` missing: only speech needs it, so `doctor` still ends with 0 and a montage to music works. For speech,
  `brew install whisper-cpp` (Linux: the script above), or set `SIFTCUT_WHISPER` to your `whisper-cli`.
- `MISSING SIFTCUT_HOME is <path>, but that folder does not exist`: SiftCut will not quietly make that folder
  somewhere else. Connect the drive it is on, or create the folder (`mkdir -p <path>`).

## 3. The first run seems to hang

It is most likely downloading a model. Since 0.1.9 each download says what it is and how big when it starts
(`Downloading the image model (156 MB, only this once) to …`) and then how far it is (`79 of 156 MB (51%)`); in a log
file or an AI client that line comes every ten seconds. Before 0.1.9 nothing was shown. Each model is downloaded once;
afterwards SiftCut works offline.

| For | Downloaded | Measured on disk (2026-12-27) |
|---|---|---|
| a landscape montage | CLIP, the model that tells which way up a picture is, the beat model | 247 MB |
| a vertical or square montage | the model that finds each shot's subject | 43 MB more |
| Mandarin speech | whisper `large-v3-turbo-q5_0` and the voice detector | about 575 MB more |
| English speech | whisper `base.en` (148 MB by the README's table) | not downloaded for this page |

- A download that does not connect, or runs under 1 kB/s for 30 seconds, is tried again (three times) and then fails
  with `Could not download …` or `Could not load … (downloaded once from huggingface.co into …)`. Run the command
  again when the connection is back.
- Where they go: `~/.cache/siftcut/models`, or `$SIFTCUT_HOME/models` when `SIFTCUT_HOME` is set, or the folder named
  in `SIFTCUT_MODELS_DIR`. `siftcut doctor` prints the folder in use.
- A whisper model you already have: `siftcut transcribe <folder> --model /path/to/ggml-model.bin`.

## 4. Transcribing is slow

- English uses `base.en`. Mandarin and other languages use `large-v3-turbo-q5_0`, which is slower: roughly real time
  on 4 CPU cores in an earlier test, and 16 minutes for an 84-minute trip on the test Mac (README, Limits). On an M5
  Pro, 2 minutes 52 seconds of Mandarin took 52 seconds while the machine was busy.
- Clips that are mostly silent, and clips in which no voice is heard, are not sent to whisper at all.
- A second run reuses transcripts of clips that have not changed.
- `-t <n>` sets the number of threads (default: all cores). `--model <name>` picks another model; an English-only
  model with another language stops with `The model … only knows English`.
- On a Mac, whisper.cpp from Homebrew comes with Metal acceleration.

## 5. Phone footage and "Variable frame rate"

- `scan` flags a clip (`VFR!`) when its frame intervals are irregular, and warns:
  `Re-run with --fix-vfr to make a CFR proxy.`
- `siftcut scan <folder> --fix-vfr` makes a constant-frame-rate copy of those clips only, in the work folder's
  `proxies/`. The originals are not changed. `siftcut go` turns this on by itself.
- If you had already transcribed and planned, run `transcribe`, `plan` and `export` again after it.
- Not every phone clip is flagged: of twelve iPhone clips tried on 2026-12-27 none was, and the option made no copies.
  `--fix-vfr` has been seen at work only on generated test footage.

## 6. HLG clips look blown out, or yellow and flat, in DaVinci Resolve

- Blown out: Resolve's automatic colour management was on. It overexposed the iPhone HLG clip it was tried on, and
  together with SiftCut's LUT the clip would be converted twice.
- Yellow and flat: colour management is off (DaVinci YRGB, as it should be) but the conversion LUT is not on the
  clips yet. FCPXML cannot attach a LUT in Resolve.
- On a Mac with Resolve installed, `siftcut export` puts the LUTs into Resolve's LUT folder and two entries into
  Workspace → Scripts: **SiftCut import \<folder\>-\<id\>** (a new project, the timeline, its markers, the LUTs) and
  **SiftCut LUT \<folder\>-\<id\>** (the LUTs on a timeline you imported by hand). With colour management on, the
  script puts nothing on and leaves a red marker that says why. `SIFTCUT_RESOLVE=off` stops SiftCut writing these.
- Elsewhere, by hand: [export.md, "Colour: the LUTs in DaVinci Resolve"](export.md).
- Final Cut Pro 13: a cut with HLG or PQ clips is written as FCPXML 1.11, and the iPhone HLG clips tried looked right.
- Not tried: log footage with these scripts, the App Store version of Resolve.

## 7. No markers after importing into DaVinci Resolve

Resolve reads no markers from FCPXML. Either use **SiftCut import** (above), which adds them, or after importing by
hand right-click the timeline in the Media Pool: Timelines → Import → Timeline Markers from EDL →
`timeline-markers.edl` (`rejects-markers.edl` for the rejects timeline). Every reason is also in `decisions.md`.

## 8. Premiere Pro

**Not yet imported into Premiere by anyone.** `export` writes `timeline.xml` (Final Cut Pro 7 XML, which Premiere
reads; it reads neither FCPXML nor OTIO). So far that file has been read back with OpenTimelineIO's own FCP 7 adapter
and imported into Resolve. Expect, compared with the FCPXML: hard cuts without audio fades (select all, ⌘⇧D), markers
on the sequence without colours, no automatic crop for a vertical sequence, and no zoom keyframes, editable titles or
end fade. Details: [export.md, "Open in Premiere Pro"](export.md). If you try it, please say how it went:
<https://github.com/ouyowu/siftcut/issues>.

## 9. Is my footage uploaded anywhere?

- No. Scanning, transcription, tagging, beat finding, colour and the review page (`127.0.0.1`, this computer only) all
  run locally. The only network use is downloading the models once. The usage reporting of the ONNX runtime SiftCut
  uses is switched off before every model is loaded, and a test checks it.
- With the optional AI director (MCP), your own AI client receives transcripts, small contact-sheet pictures, file
  names, recording times and the brief, and sends them to whichever service it uses. After `siftcut review` has run,
  it also gets the *path* of each clip's small 540p review copy; a client that can watch video may open it. Your
  original files are never given to it. See [mcp.md, "Privacy"](mcp.md).
- To send nothing to any AI service, do not use MCP: `siftcut plan` for a talking video, `siftcut go --music` for a
  montage.

## 10. It ended with "exit code 2"

The footage could not fill the length you asked for. `go` made the cut it could, wrote the timelines and
`preview.mp4`, and said so: `preflight: draft (exit code 2): 1 gap open in cut_plan.json`, then
`Your cut is ready: … s (you asked for … s; the footage is too short to fill it without repeating a shot). Watch …/preview.mp4.` and
`preflight: draft, exit code 2 [short_of_target]`. The "gap" is the missing
length at the end, not a hole in the timeline: the timeline is simply shorter. Watch the preview, then add footage or
ask for a shorter `--length`. Run from source, pnpm adds `ELIFECYCLE Command failed with exit code 2.`

## 11. Which version do I have, and how do I remove it?

`siftcut --version` prints the version. To remove a package install: `npm uninstall -g siftcut`. That leaves what
SiftCut wrote: the models (`~/.cache/siftcut/models`, or the `models` folder inside `SIFTCUT_HOME`) and the analysis
(a `.siftcut` folder inside each footage folder, or `SIFTCUT_HOME`). Delete those folders in Finder if you want the
space back. Your footage is not in any of them.

## 12. Where are the files it made? I cannot see them in Finder

Unless you set a work folder, they are in a folder called `.siftcut` inside your footage folder, and the timelines and
`preview.mp4` in `.siftcut/export/`. Finder hides names that begin with a dot: press ⌘ + Shift + . (full stop) to show
them. `go` and `export` end with a line that names the folder (`Everything is in …`), and `open "<that path>"` in Terminal
opens it. To have everything in one place of your own choosing, set `SIFTCUT_HOME`
([getting started, section 2](getting-started.md#2-check-the-tools-and-choose-where-files-go-doctor)); then nothing is
written next to your footage.

## 13. Which Node.js does it need?

Node.js 20 or newer. The package has been installed and run with Node 22, and on 2026-12-27 with the Node that
Homebrew gave that day (Node 26): there a montage of generated clips was cut to music, and nothing else was run.
`node --version` shows yours.

## 14. I ran `go` again and the cut did not change

That is meant: a `cut_plan.json` that is there may hold your edits, so `go` keeps it and only makes the rest again.
To change a talking cut, use the review page (`siftcut review <folder>`), or ask your AI client for the change. To
have a montage cut again from nothing: `siftcut montage <folder> --force`; for a talking video `siftcut plan <folder>
--force`. Both save the old cut as a backup first.

## 15. `-l zh`, `--lang zh`, `--taiwan`: which is which?

- `-l zh` (`--language zh`) says the **speech in the footage** is Mandarin. Without it SiftCut transcribes as English.
- `--lang zh` only changes the language of SiftCut's **own messages** on the commands that have it. It changes nothing
  in the cut.
- `--taiwan`, on `export`, writes the **subtitles and titles** in Traditional Chinese with Taiwan's words.

## 16. I clicked "Export timelines" on the review page: where is `preview.mp4`, and why is Terminal still busy?

The page's export writes the timelines, the rejects and `decisions.md`, but no `preview.mp4`: the page itself is the
preview. `siftcut export <folder>` makes one. Terminal stays busy because the page is served from it; every change is
already saved, so press Ctrl+C there when you are done.

## 17. Can my AI client use SiftCut after the three-line install?

Yes. The command to register is `siftcut --mcp`; in Claude Code:
`claude mcp add --scope user siftcut -- siftcut --mcp`. If the client does not find it, give the full path that
`which siftcut` prints. Other clients: [the AI director](mcp.md). Started this way the server answered with its 16
tools; a whole cut directed through a package install has not been made.
