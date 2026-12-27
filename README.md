# SiftCut

A local-first AI rough-cut assistant for **travel and daily vlogs**, and for talking-head videos. Point it at a folder
of clips, hundreds of them, and get an editable timeline for **DaVinci Resolve or Final Cut Pro** (an XML for Premiere Pro is written too; nobody has
opened one in Premiere yet): the
usable shots picked and cut on the beat of your song, in the order of the trip, or the best take of every line with
the flubs and dead air out. Every decision is explained, nothing you shot is deleted or re-encoded, and your footage
never leaves your computer.

## Install

Never used Terminal? [Getting started](docs/getting-started.md#1-install-once) takes it from opening the window.

**The short way, without cloning.** On a Mac, open Terminal and paste these lines one by one (the first needs
[Homebrew](https://brew.sh); whisper.cpp is only for speech):

```sh
brew install node ffmpeg whisper-cpp
npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.8/siftcut-0.1.8.tgz
siftcut doctor
```

This installs a built package from the release page (SiftCut is not on the npm registry). From then on the command is
`siftcut` in any folder: no `pnpm`, no alias. To update, run the second line again with the new version number in both
places of the address. So far this has only been installed on macOS (Node 22: under ten seconds, about 490 MB on disk
with its dependencies). It was also installed with the Node that Homebrew gave on 2026-12-27 (Node 26), and a montage of generated clips was cut to music with it; real footage, speech, the review page and the first download of the models were not run on Node 26.

**From source,** to follow the newest changes or to change the code:

```sh
brew install git node pnpm ffmpeg whisper-cpp
git clone https://github.com/ouyowu/siftcut
cd siftcut
pnpm install
pnpm siftcut doctor
```

`doctor` checks the tools and shows where files go. pnpm warns about ignored build scripts: leave them
([why](#development)).

**On Linux**, install Node.js 20+, pnpm and ffmpeg your own way; speech also needs whisper.cpp, built by
`./scripts/install-whisper.sh`. **Nobody has run that script, or transcribed anything, on Linux yet**: what it needs is
in the [FAQ](docs/faq.md#1-installing-the-warning-and-siftcut-command-not-found), what the tests cover on Linux under [Status](#status).

**Only if you installed from source:** inside the `siftcut` folder every command is `pnpm siftcut …`. To type just
`siftcut …` from anywhere, as the rest of this page does, set the alias of
[Getting started, section 1](docs/getting-started.md#1-install-once). After the package install skip it: `siftcut`
already works.

## Quick start

A step-by-step version of this section, with the output each command printed on real footage and the common errors:
[`docs/getting-started.md`](docs/getting-started.md) (繁體中文：[`docs/getting-started.zh-TW.md`](docs/getting-started.zh-TW.md)).

A montage of a trip, cut to a song (or several, in order, for a long video). Put your own folder and song in place of
these two; dragging one from Finder into the Terminal window types its path:

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
```

The first run downloads its models (about 250 MB) and shows no progress, so it can look stuck for a few minutes.
Several songs go after one `--music`: `--music one.mp3 two.mp3`. Add `--aspect 9:16` for a vertical cut, `--lang zh` for messages in Chinese. At the end it lists the files: watch
`preview.mp4`, then open `timeline.fcpxml` in your editor ([how to open it in each editor](#7-export-and-open-in-your-editor)). What each file
is for: [What you get](#what-you-get); what has and has not been tried in each editor: [Status](#status).

If the footage cannot fill the length you asked for, `go` still makes the cut it can and ends with exit code 2
(`preflight: draft`, and a line beginning `[short_of_target]`). Nothing is broken: watch the preview, then add footage
or ask for a shorter `--length`. The exit codes: [step 7](#7-export-and-open-in-your-editor).

A talking video (add `-l zh` when the speech is Mandarin; `--lang zh` only changes the language of the questions and
messages):

```sh
siftcut go ~/Footage/tripod-video
```

It scans the footage, asks a few questions about the video (once), transcribes it, makes the rough cut with rules and
opens the review page, where you check it and click **Export timelines**. Run it again any time: the slow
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

Early. Every step runs and is covered by tests on generated footage; how far each has been tried on real footage:

| | Tried on | Result |
|---|---|---|
| Montage cut to music (`go --music`) | a Japan trip: 200 clips, 84 min, 45 GB | imported into DaVinci Resolve 21: cuts on the beat, dissolves and song in place |
| Talking vlog with B-roll, teaser and music bed (AI director) | two 10-minute episodes of the same trip | imported into Resolve: clips, B-roll, titles, fades |
| Shot search and tags (`tag`, `find`): **Beta** | 50 frames sampled from the Japan trip, judged by eye | top tag fits 35 of 50: food, rooms, streets, night, animals right; arcades, toys, expo booths, signs fall back to the nearest tag. The "unusable" score (**Experimental**) flagged 10 of them, none really unusable, so it only lowers a shot's chances |
| Review page (`review`) | the first 10-minute episode: 225 lines, 74 clips | keep, leave out, move, swap take, pauses, undo and export from the page all write `cut_plan.json`; the 540p browser copies took 11 minutes and 221 MB. Playback works in a real browser (seven changes of clip in a row); its sound has not been checked, and its phone-width layout only at 390 px in headless Chrome, not on a phone. What the page gained since 0.1.6 (keys, errors, a shot brought back as it was) was checked on small projects, not on this one again |
| Talking-head takes and retakes: **Experimental** | 25 lines said twice in the Japan trip (no deliberate retakes) | a line repeated in one breath ("咖啡咖啡") ranks above the clean one in 5 of 25; untested on real retakes |
| A trip sorted into episodes and sections before cutting (`catalog`, [series](docs/series.md)): **Experimental** | one island trip: 238 clips, 289 min | catalogued in under 10 minutes and sorted into 4 episodes by an AI client; three of them cut by their outlines. Tried on this one shoot only |
| A lively, variety-show style cut (zooms, reaction titles, title sounds): **Experimental** | cuts from the same trip | zoom keyframes and titles come into Final Cut Pro and Resolve and stay editable there; one 9½-minute cut made with it, not yet finished by hand in an editor |
| Final Cut Pro 13 | a 3-minute montage of a 139-clip island trip, a 10-minute talking cut, the sorted event (`organize`); a 60-second, 27-shot montage from import to export | imported with no warning seen; clips, dissolves, markers, keyframes and keywords match in the XML it exports again. Muted shots played their camera sound; they are now written at −96 dB, and the film exported from the 60-second montage has no camera sound under the song (measured, not listened to). Its picture matches SiftCut's preview, one frame of each shot compared. HDR clips from an iPhone (HLG) were blown out there; a cut with HDR is now written as FCPXML 1.11 and they look right (12 uses in a 9½-minute cut). Log colours not checked |
| Premiere Pro, CDL | | not yet imported into those (the Premiere XML and the OTIO do import into Resolve). Paths with Chinese, spaces, `&`, `%`, `<>`, `#`, `'` are written correctly in every format (checked, not imported) |
| Markers (why each piece is there) | the Japan montage, Resolve 21 | not read from FCPXML; the import script (Mac) or `timeline-markers.edl` brings all of them, in their colours, with notes |

Speech: English and Mandarin (other whisper languages untested). macOS is the main platform.

The imports in the table were made as each part was built; no build since 0.1.1 has been imported into an editor
again. What changed in each build, and what was not tried for it: [CHANGELOG.md](CHANGELOG.md).

Messages in Chinese (`--lang zh`, on the commands whose `--help` lists it): the text after a warning's or a gap's label
is still English, the Chinese beside Resolve's menu names was not compared with its Chinese interface, and no native
reader has read it through.

**Linux:** the test suite passes there on every change (GitHub's Ubuntu runner, x64, Node 20, with only ffmpeg
installed), but with the five transcription tests and the one test of the real tagging model skipped, because
whisper.cpp and that model are not on the runner. So scanning, planning, montage and export are exercised on Linux by
the tests; **speech transcription, the real tagging model and a whole cut of real footage have not been run on Linux.**
On the Mac the tests are run on Node 22. Not tried at all: the three install lines on a clean Mac, from nothing; Linux on
ARM; the tests on Linux with a Node other than 20; Windows.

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
into Resolve's own folders ([docs/export.md](docs/export.md)). `SIFTCUT_RESOLVE=off` stops that.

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
Gemini CLI and Antigravity work too: [the AI director](docs/mcp.md).

For a music montage, the steps are also packaged as an agent skill (Claude Code, Codex, Antigravity and other clients
that read skills):

```sh
npx skills add ouyowu/siftcut
```

It installs `siftcut-vlog`, the instructions your AI client follows (scan → tag → music → montage → export). SiftCut
itself must be installed as above.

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

### Optional: what each shot shows (local AI)

```sh
siftcut tag ~/Footage/tripod-video        # --lang zh for Chinese
```

A small image model (CLIP) runs on your computer and tags every scene frame: landscape,
street, food, people, performance… It also marks stretches that look unusable: the camera carried or set down, out of
focus, too dark. Each frame also gets a shot size (wide, medium, close-up). Marked only, nothing is removed; the AI director gets them
as hints. On real travel footage most of these marks were wrong, so the montage only prefers other shots to them, never
holds them back.

A second model looks at which way up each frame is: a camera worn on the body or hung somewhere
keeps the rotation it had when recording began, so half a clip can be upside down. The montage holds such stretches back
as it does nearly black ones: used only when nothing else fits. It can be wrong under water, straight down, in the dark
and on pictures of pictures. SiftCut does not turn them; do that in your editor. Tagging takes longer with it: about 0.2 s
a frame on an M-series Mac.

Then `siftcut find ~/Footage/trip "dancers in costume"` finds shots by what they show
(English, or a tag name such as 美食).

### Optional: a whole trip, several films

```sh
siftcut catalog ~/Footage/trip -l en
```

Minutes for hundreds of clips: pictures and first words of everything. Your AI client then sorts it into episodes with sections, and each episode's cut is held to its outline, one subject after the other. **Experimental**: tried on one shoot. See [`docs/series.md`](docs/series.md).

### A montage, step by step

`siftcut go … --music` ([Quick start](#quick-start)) runs these in order: scan, tag, music, montage, colour balance,
export. It reuses the scan, the tags and the camera profiles, and keeps an existing `cut_plan.json`, as it may hold
your edits; `siftcut montage ~/Footage/trip --force` cuts again (the old cut is backed up first). Each step is also
a command of its own:

### Optional: the song to cut to

```sh
siftcut music ~/Footage/trip ~/Music/song.mp3      # --lang zh for Chinese; a long video: several songs, in order
```

Finds the tempo, every beat and how loud each beat is (the build-up and the drop), on your computer, with the Beat This!
beat model. Only these numbers are saved; the song is not copied.

### Optional: a montage cut to the song

```sh
siftcut montage ~/Footage/trip --length 60 --aspect 9:16   # after tag and music; defaults: all the songs' length, the brief's aspect or 16:9
```

Cuts usable shots on the song's beats in the order of the trip: the shoot falls into moments (another place or time of
day wherever the recording pauses 20 minutes or more), and the cut shows a few of them properly, about four shots
each, spread over the trip (a busy hour does not take over). Each moment opens on its widest shot, the rest follow in
recording order, a clip once and no look-alikes while there are others. Every shot lasts at least 2 s; longer where
the song is quiet (for this song), quicker in a short cut. The
result is `cut_plan.json`, exported as usual: the timelines carry the song on their audio track from the start (the
clips' own sound is left off), and `preview.mp4` plays it. A cut shorter than the song (`--length 60`) uses the song's
loudest stretch, the chorus or the drop, not its intro. A longer cut (say a 10-minute vlog with `--length 600`) plays
the songs back to back, dissolving where the next one begins, with a chapter marker wherever the shoot moves on to
another day, place or time of day. A vertical (or square) cut of landscape footage moves the frame
on each shot to its main subject (a person, an animal, a dish) on all its thumbnails, found by a second small local
model (DETR), or else to the part that best shows what the shot is of. Where a crop would cut
the subject or someone else in two (a close-up wider than the frame, someone walking across it, people at its edge),
the whole shot is kept instead: over a blurred copy of itself in `preview.mp4`, with bars in the timeline. Cuts are hard cuts on the beat, with a
short dissolve where the place or time changes (20+ minutes apart) and in the song's quiet passages. First version, by
rules.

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
- Shot tags only steer the choice (see Status); check the cut.
- A montage is never longer than its footage can fill without showing a shot twice: asked for more, it is cut shorter and says so (33 clips, 18 minutes of footage, asked for 10 minutes: 2 minutes 33 seconds). A long, steady scene can show two different stretches. Very shaky seconds are cut off, but what a shot shows is not judged: look through the cut and swap what doesn't belong.
- Some cameras mark a clip as turned when it is not, and every player and editor then shows it on its side. SiftCut knows this of the DJI Osmo Nano (8 marked clips on one trip: 6 upright pictures laid over, 2 looking straight down): a montage uses such clips only where nothing else fits and names them, and the AI director is told. Nothing is turned back for you: in your editor, rotate the clip. The tagging model (CLIP) cannot see which way is up (tried: it picked the right way for 16 of 109 frames); the second model that looks at this ([which way up](#optional-what-each-shot-shows-local-ai)) only holds stretches back, and can be wrong.
- Over music whisper sometimes writes a subtitle credit nobody said ("中文字幕:CM 李宗盛"); SiftCut takes those out. When whisper gives the words one by one, a sentence that talks about subtitles ("今天教大家做中文字幕：第一步") loses "中文字幕：" the same way. The words alone do not tell the two apart.
- Log footage whose files do not say which log it is (DJI Pocket 3 files all say Rec.709, even when they look flat) gets no LUT until you name the format: `export` says which clips, once per camera.
- Speed: on the Japan trip above (200 clips, 84 minutes) on the test Mac, `scan` took 23.5 minutes and Mandarin
  `transcribe` 16 minutes. On an Apple M5 Pro, 50 4K clips (7.25 GB, 16.5 minutes) went from `scan` to `export` in
  5 minutes 42 seconds. Since then SiftCut decodes on the Mac's media engine, with the same measurements and the same
  preview frames: on six 4K clips `scan` went from 54 to 15 seconds, and an 8-shot `export` from 37 to 24. The whole
  trips were not timed again, and nothing on other machines yet.

## Docs

[Getting started](docs/getting-started.md) · [questions people ask first](docs/faq.md) · [Shooting](docs/shooting.md) · [a trip into episodes](docs/series.md) · [edit presets](docs/presets.md) · [AI director](docs/mcp.md) ·
[review page](docs/review.md) · [export](docs/export.md) · [compare with the finished film](docs/compare.md) · [colour](docs/color.md). 中文版：[`docs/zh/`](docs/zh/)；繁體中文：[`README.zh-TW.md`](README.zh-TW.md)。

## Development

After [Install](#install):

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
