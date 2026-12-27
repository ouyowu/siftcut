# SiftCut

A local-first AI rough-cut assistant for **travel and daily vlogs** and for **talking-head videos**. Point it at a
folder of clips and get an editable timeline for **DaVinci Resolve or Final Cut Pro** (a Premiere Pro XML is written
too; nobody has opened it in Premiere yet):

- **A trip:** the usable shots, in the order of the trip, cut on the beat of your song.
- **A talking video:** what you said, with the flubs and dead air out.

Every decision is explained, nothing you shot is deleted or re-encoded, and your footage never leaves your computer.

## Install

Never used Terminal? [Getting started](docs/getting-started.md#1-install-once) takes it from opening the window.

**The short way, without cloning.** On a Mac, open Terminal and paste these lines one by one (the first needs
[Homebrew](https://brew.sh); whisper.cpp is only for speech):

```sh
brew install node ffmpeg whisper-cpp
npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.12/siftcut-0.1.12.tgz
siftcut doctor
```

This installs a built package from the release page (SiftCut is not on the npm registry). From then on the command is
`siftcut` in any folder: no `pnpm`, no alias. To update, run the second line again with the new version number in both
places of the address. So far this has only been installed on macOS (Node 22: under ten seconds, about 490 MB on disk
with its dependencies). It was also installed with the Node that Homebrew gave on 2026-12-27 (Node 26), and a montage of generated clips was cut to music with it; real footage, speech, the review page and the first download of the models were not run on Node 26.

**From source** (to follow the newest changes or to change the code), **on Linux**, and the alias a source install
needs: [Getting started, section 1](docs/getting-started.md#1-install-once). On Linux, speech needs whisper.cpp built
by `./scripts/install-whisper.sh`; **nobody has run that script, or transcribed anything, on Linux yet**
([what the script needs, in the FAQ](docs/faq.md#1-installing-the-warning-and-siftcut-command-not-found); [what the tests cover on Linux](docs/tested.md#on-real-footage)).

## Quick start

A five-step first run, with expected output and troubleshooting:
[`docs/getting-started.md`](docs/getting-started.md) (繁體中文：[`docs/getting-started.zh-TW.md`](docs/getting-started.zh-TW.md)).
First-use feedback or errors: [open a GitHub issue](https://github.com/ouyowu/siftcut/issues/new/choose) (do not upload original media).

A montage of a trip, cut to a song (or several, in order, for a long video). Put your own folder and song in place of
these two; dragging one from Finder into the Terminal window types its path:

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
```

The first run downloads its models (about 250 MB, once): each says its size when it starts and how far it is.
Several songs go after one `--music`: `--music one.mp3 two.mp3`. Add `--aspect 9:16` for a vertical cut, `--lang zh` for messages in Chinese. At the end it says where the files are (by default in `.siftcut/export/` inside your footage folder, which Finder hides until you press ⌘⇧.): watch
`preview.mp4`, then open `timeline.fcpxml` in your editor ([how to open it in each editor](#7-export-and-open-in-your-editor)). What each file
is for: [what is in `export/`](docs/getting-started.md#5-what-is-in-export); what has and has not been tried in each editor: [Status](#status).

If the footage cannot fill the length you asked for, `go` still makes the cut it can and ends with exit code 2
(`preflight: draft`, and a last line ending in `[short_of_target]`). Nothing is broken: watch the preview, then add footage
or ask for a shorter `--length`. What exit codes 0, 2 and 1 mean: [the export step](#7-export-and-open-in-your-editor).

A talking video (add `-l zh` when the speech is Mandarin; `--lang zh` only changes the language of the questions and
messages):

```sh
siftcut go ~/Footage/tripod-video
```

It scans the footage, asks a few questions about the video (once), transcribes it, makes the rough cut with rules and
opens the review page, where you check it and click **Export timelines**; press Ctrl+C in Terminal when you are done. Run it again any time: the slow
analysis is reused, and a cut you have already edited is never replaced; a montage's colour balance and preview are
made again (2 minutes instead of 7 for 33 clips and a 60-second cut on an M5 Pro). Outside a terminal (a script, an agent), nobody answers
the questions: fill in the brief first with `siftcut brief <folder> --preset <id> --yes --set <field>=<value>` (every built-in
preset has at least one required field; `siftcut presets <id>` shows them), then run `go`. The walkthrough below is the same, step by step, plus the
AI director.

## What you get

- **A montage of a whole trip:** usable shots (not shaky, blurred or dark) picked from every part of the shoot, cut on
  the beats of your songs, one song or a playlist for a long video, landscape or vertical with the frame following the
  subject.
- **A talking video:** the best take of every line, cuts on measured pauses (never inside a word), B-roll over the
  lines, a teaser, a music bed, subtitles. Made by rules, or by your AI client as the director (MCP).
- **An editable timeline, not a rendered video:** `timeline.fcpxml` (Resolve, Final Cut), `timeline.xml` (Premiere),
  `timeline.otio`, plus a low-quality `preview.mp4` to watch first.
- **Nothing silently lost:** everything left out goes on a separate `rejects` timeline, and `decisions.md` lists every
  decision and why.
- **Colour (optional):** log and HLG footage to normal colour from published formulas, and shots matched to each other.

## Status

Early. Every step runs and is covered by tests on generated footage. How far each has been tried on real footage, in
full: [docs/tested.md](docs/tested.md).

| | Status | Tried on |
|---|---|---|
| Montage cut to music (`go --music`) | works | a 200-clip Japan trip, imported into DaVinci Resolve 21 |
| Talking vlog with B-roll, teaser and music bed (AI director) | works | two 10-minute episodes, imported into Resolve |
| Review page (`review`) | works | a 10-minute episode of 225 lines; not on a phone |
| DaVinci Resolve 21 | imports | cuts, dissolves, song; markers through the import script or the marker EDL |
| Final Cut Pro 13 | imports | montages and a talking cut; one montage from import to export. Log colours not checked |
| Premiere Pro | **not tried** | the XML is written; nobody has opened one in Premiere |
| Shot tags and search (`tag`, `find`) | **Beta** | top tag fits 35 of 50 sampled frames |
| Takes and retakes, a trip into episodes, the variety-show style | **Experimental** | one shoot each |

Speech: English and Mandarin. macOS is the main platform; on Linux the tests pass but speech and real footage have
not been run; Windows has not been tried. 0.1.1 and the builds after it have not been imported into an editor.
[CHANGELOG.md](CHANGELOG.md) says what changed in each build.

## Models, files and privacy

> **Privacy.** Analysis, transcription, image tagging and beat finding all run on your computer. Nothing is uploaded.
> The only network use is downloading the models once (below). The optional AI director is your own AI client: it
> reads SiftCut's summaries, transcripts and small contact-sheet images, so those go to whichever AI service that
> client uses; the footage itself does not.


**Models.** Each is downloaded once, on first use, from huggingface.co (Silero VAD from GitHub) into the models folder; no account is needed, and
afterwards SiftCut works offline. A landscape montage needs about 250 MB of them (247 MB of files when measured), a vertical or square one about 43 MB more:

| Model | For | Size |
|---|---|---|
| whisper `base.en` / `large-v3-turbo-q5_0` | English / Mandarin speech (`transcribe`) | 148 MB / 574 MB |
| Silero VAD (MIT) | where a voice is heard (`transcribe`, `catalog`) | 2 MB |
| CLIP ViT-B/32, 8-bit | what each shot shows, unusable stretches (`tag`) | ~156 MB |
| deep-image-orientation-detection (MIT) | shots on their side or upside down (`tag`) | 81 MB |
| DETR ResNet-50, 8-bit | the subject, for vertical cuts of landscape footage | ~43 MB |
| Beat This! small | the beats of a song (`music`) | 10 MB |

**Where files go.** By default SiftCut writes its analysis into a `.siftcut` folder inside your footage folder and keeps
the models in `~/.cache/siftcut/models` (Finder hides folders that begin with a dot: ⌘⇧. shows them). To keep both off
your system disk (or out of the footage folder), make a folder for them and name it in `SIFTCUT_HOME`; then nothing at
all is written next to your footage:

```sh
mkdir -p /Volumes/Work/siftcut
echo 'export SIFTCUT_HOME=/Volumes/Work/siftcut' >> ~/.zshrc
source ~/.zshrc
```

One exception: on a Mac with DaVinci Resolve, `export` puts an import script, and the LUTs your log and HDR clips need,
into Resolve's own folders ([which folders, and how to remove them](docs/export.md#colour-the-luts-in-davinci-resolve)). `SIFTCUT_RESOLVE=off` stops that.

## Walkthrough

A talking video in seven steps, then the steps of a montage, then colour.

### 1. Shoot

Nothing to learn: **if you flub a line, just say it again.** SiftCut finds the takes and picks the best one. Whatever
you naturally say when you stop ("sorry", "ugh", "let me try that again", "from the top") is understood. Two optional
one-word commands, said on their own with a short pause: **"Cut."** drops the line you just said, **"Keep."** marks
the take to use. See [`docs/shooting.md`](docs/shooting.md) and the card for next to your camera,
[`docs/assets/shooting-card.png`](docs/assets/shooting-card.png).

### 2. Scan

```sh
siftcut scan ~/Footage/tripod-video              # add --fix-vfr for phone footage, -r to include subfolders
```

One pass per clip: audio for transcription, silence, blur, exposure, black frames, scenes and a contact sheet. Misfires
and black clips are flagged, never deleted. Phone clips with a variable frame rate are flagged; `--fix-vfr` makes
constant-frame-rate copies so cuts land exactly. Running it again only re-reads clips that changed.

### 3. Brief

```sh
siftcut brief ~/Footage/tripod-video
```

Pick an edit recipe (`explainer`, `commentary`, `review`, `interview`, `short-clip`, `narrated-vlog`, `event-recap`,
`selects`; `siftcut presets` lists them, `siftcut presets <id>` shows one's fields, and the footage suggests one) and answer a few questions. This sets the pacing, aspect ratio and target length,
and writes the instructions for the AI director. Add `--like <a video you already edited>` to take the pacing from
your own last video instead; a montage then takes its shot lengths from it too. See [`docs/presets.md`](docs/presets.md).

### 4. Transcribe

```sh
siftcut transcribe ~/Footage/tripod-video
```

Word-level transcription with whisper.cpp (model `base.en`, downloaded on first use; `--model small.en` is slower and
usually more accurate). For Mandarin, add `--language zh`: it uses `large-v3-turbo-q5_0` (574 MB, which tools that count in 1,024s show as 547; small models got much
spontaneous Chinese wrong), which is slower, roughly real time on 4 CPU cores in our test. Other languages
(`--language ja`, `auto`, …) use the same model but are untested. Each sentence gets cut points snapped to the real start and end of speech. If whisper spells a
name wrong, run it again with `--vocab "Manfrotto, Osmo Pocket 3"` (`brief` suggests the command with your names). Keep
it to names: whisper also copies the style of what you give it, so a sentence there can make it drop "sorry" and
restarts, which SiftCut needs to find retakes.

Over wind, water or music whisper makes up sentences. A small voice detector (Silero VAD) listens first: a line with no
voice under it is left out and counted in the output, and a clip without a voice is not transcribed at all.

### 5. Cut

**With your AI client as the director** (recommended). Register SiftCut once in Claude Code:

```sh
claude mcp add --scope user siftcut -- siftcut --mcp        # after the package install
claude mcp add --scope user siftcut -- <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp   # from source: <repo> is the full path of the siftcut folder
```

Then ask it, in that folder: *"Use SiftCut to make a rough cut of ~/Footage/tripod-video."* It reads every clip
(transcript and contact sheet), writes a summary and shot tags per clip (`report.md`), and saves `cut_plan.json`.
Later you can ask for small changes, such as *"use the second take of the opening"* or *"keep that pause longer"*,
without re-cutting everything. SiftCut never calls a model itself. **What the AI sees** is in the [privacy note](#models-files-and-privacy):
transcripts and contact-sheet images, never your original files; a client that can watch video (e.g. Gemini CLI) may
also open the small 540p review copies. Use `siftcut plan` below to keep everything on your computer. Codex CLI,
Gemini CLI and Antigravity work too: [how to register each client](docs/mcp.md).

For a music montage the steps are also packaged as an agent skill, `npx skills add ouyowu/siftcut`:
[the montage skill](docs/mcp.md#install-the-montage-skill-any-client-that-reads-skills).

**Without AI:**

```sh
siftcut plan ~/Footage/tripod-video
```

Either way the result is `cut_plan.json`, a plain file you can also edit by hand (`siftcut plan ~/Footage/tripod-video --check` validates it). It is
never overwritten by a later `plan` unless you pass `--force`, which backs it up first.

### 6. Review

```sh
siftcut review ~/Footage/tripod-video
```

Opens a page on your own computer. Every line of the footage in cut order; left-out lines struck
through with their reason; lines you said several times show every take with its score, to play and swap. Play the
whole cut or one line, undo, and every change is saved to `cut_plan.json` at once. **Export timelines** on the page writes the timelines, the rejects
and `decisions.md` but no `preview.mp4` (the page is the preview; `siftcut export` makes one). The first time it makes small H.264
copies of the clips, because browsers can't play most camera files. See [`docs/review.md`](docs/review.md).

### 7. Export and open in your editor

```sh
siftcut export ~/Footage/tripod-video
```

Writes to the `export/` folder: the timelines, the `rejects` timelines, `decisions.md` and a low-quality
`preview.mp4` to watch. The timelines point at your original files.

- **DaVinci Resolve on a Mac:** Workspace → Scripts → **SiftCut import \<folder\>-\<id\>** (the footage folder's name with an 8-character id after it). One click makes a new project with the
  timeline, its markers and the LUTs your log and HDR clips need (it saves the project you have open first).
- **DaVinci Resolve elsewhere, or by hand:** create a project with the frame rate `export` prints, then File → Import →
  Timeline → `timeline.fcpxml`. Resolve reads no markers from it: add them with Timelines → Import → Timeline Markers from EDL →
  `timeline-markers.edl` (right-click the timeline in the Media Pool).
- **Final Cut Pro:** File → Import → XML → `timeline.fcpxml`.
- **Premiere Pro:** File → Import → `timeline.xml`. Cuts are hard cuts; select all and press ⌘⇧D for default audio
  crossfades.

`siftcut check ~/Footage/tripod-video` checks the cut without writing timelines. It and `export` end with exit code 0
(every piece is bound to a file and a valid range), 2 (a draft with open gaps, listed in `preflight.json`) or 1 (cannot
be exported).

Then read the "To review" list at the top of `decisions.md`. Details and what to check on first import:
[`docs/export.md`](docs/export.md).

When the film is finished, see how much of the rough cut you kept (export your timeline as FCPXML from Final Cut Pro
or DaVinci Resolve; nothing is changed or sent anywhere):

```bash
siftcut compare ~/Footage/tripod-video finished.fcpxml
```

See [`docs/compare.md`](docs/compare.md).

Other commands, each with `--help`: `siftcut series <folder> <plan>` (episode folders from a series plan,
[`docs/series.md`](docs/series.md)), `siftcut takes <folder>` (rank repeated takes of a line into `takes.json`),
`siftcut organize <folder>` (every clip in one keyworded Final Cut Pro event, `organize.fcpxml`), `siftcut lessons`
(the rules you agreed to after earlier films, for the AI director), and `siftcut color profiles`, `looks`, `lut`,
`compare` ([`docs/color.md`](docs/color.md)).

### A montage, step by step

`siftcut go … --music` ([Quick start](#quick-start)) runs scan, tag, music, montage, colour (detect, then balance)
and export in order. Each is a command of its own: `siftcut find <folder> "dancers in costume"` finds shots by what
they show, `siftcut montage <folder> --force` cuts again. All of them, with vertical cuts, long videos to several
songs and chapters: [the montage, command by command](docs/montage.md). A whole trip sorted into several films first
(**Experimental**): [a trip into episodes](docs/series.md).

### Optional: colour

```sh
siftcut color detect ~/Footage/tripod-video    # which log or HDR format each clip was shot in
siftcut color apply ~/Footage/tripod-video     # LUTs per camera profile + before|after stills
```

`siftcut color balance ~/Footage/tripod-video` brings the shots' exposure and colour close to each other first (towards the film's own
median, gently; night shots and sunsets are left as they are). Converts S-Log3, V-Log, F-Log, Canon Log 3, N-Log, Apple Log, DJI D-Log, ARRI LogC, HLG and more to normal Rec.709 using the published formulas, with
an optional creative look. Formats without a published formula (e.g. DJI D-Log M) need the manufacturer's LUT. See
[`docs/color.md`](docs/color.md).

## Limits

- Not a multitrack editor: one camera, one video track for the cut (plus B-roll and titles above it). Finishing happens
  in your editor.
- A montage is never longer than its footage can fill without showing a shot twice, and what a shot shows is not
  judged: look through the cut. More, with the cameras that mark clips as turned: [the montage's limits](docs/montage.md#limits).
- Over music whisper sometimes writes a subtitle credit nobody said ("中文字幕:CM 李宗盛"); SiftCut takes those out. When whisper gives the words one by one, a sentence that talks about subtitles ("今天教大家做中文字幕：第一步") loses "中文字幕：" the same way. The words alone do not tell the two apart.
- Log footage whose files do not say which log it is (DJI Pocket 3 files all say Rec.709, even when they look flat) gets no LUT until you name the format: `export` says which clips, once per camera.
- How long things took, and on what: [measured times](docs/tested.md#speed).

## Docs

[Getting started](docs/getting-started.md) · [questions people ask first](docs/faq.md) · [a montage to music](docs/montage.md) · [what has been tried](docs/tested.md) · [Shooting](docs/shooting.md) · [a trip into episodes](docs/series.md) · [edit presets](docs/presets.md) · [AI director](docs/mcp.md) ·
[review page](docs/review.md) · [export](docs/export.md) · [compare with the finished film](docs/compare.md) · [colour](docs/color.md). 中文版：[`docs/zh/`](docs/zh/README.md)；繁體中文：[`README.zh-TW.md`](README.zh-TW.md)。

## Development

After a source install ([Getting started, section 1](docs/getting-started.md#1-install-once)):

```sh
pnpm test            # builds generated test footage on first run, then runs the suite
pnpm typecheck
pnpm fixtures        # rebuild the generated footage (23.976–60 fps, VFR, silence, black, misfire, retakes, HLG, …)
pnpm build:npm       # the installable package, in dist/npm (cd dist/npm && npm pack makes a file to install)
```

`packages/core` is the engine (a pure library); `packages/cli` is the command line, the MCP server and the review page.
Notes for contributors and AI agents: [`CLAUDE.md`](CLAUDE.md).

The build scripts pnpm 10 ignores: `onnxruntime-node`'s only fetches GPU (CUDA) libraries, which SiftCut does not use
(the CPU build is in the package); `esbuild` and `protobufjs` work without theirs.

## License

AGPL-3.0-or-later. Commercial licenses available on request.

The command line, the engine and the MCP server are free and open source, and stay that way. If enough people want a
one-click Mac app that needs no terminal, that would be a one-time purchase, no subscription.
