# Getting started: from nothing to your first rough cut

Two routes, both ending in a timeline you open in your editor:

- **A montage cut to a song** (sections 1–3, then 7): one command. The song is the sound; the clips' own sound is
  left off. Start here if you have never used Terminal.
- **A talking video** (section 4): one command that asks a few questions, or the same thing step by step. Take this
  one when what you say to the camera should stay in the cut.

On this page `~` means your home folder (`/Users/<your name>`). Every command shown was run on real footage; when,
on what, and what was not tried is [at the end](#what-this-page-did-not-try).

中文（繁體）：[getting-started.zh-TW.md](getting-started.zh-TW.md)

## First run in five steps (macOS)

You need [Homebrew](https://brew.sh); never used Terminal? Start with [section 1](#1-install-once).

1. **Install.** One line at a time. SiftCut takes about 490 MB on disk.
   ```sh
   brew install node ffmpeg whisper-cpp
   npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.14/siftcut-0.1.14.tgz
   ```
2. **Check:** `siftcut doctor`. You want `ok` in front of each tool. If one is missing, run the first line of step 1 again.
3. **Cut.** The first run also downloads the models it needs and says how far each one is. They stay in
   `~/.cache/siftcut/models`, so this happens once. If it stops, read the last lines it printed first, then
   [common errors](#9-common-errors).
   - A trip, to a song (about 250 MB of models): `siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60`
   - A talking video: `siftcut go ~/Footage/talk` (add `-l zh` for Mandarin). It asks a few questions, then opens the
     review page; click **Export timelines** there.

   It worked if you see `Everything is in …/export`. `preflight: draft` is not an error: the footage was too short for
   the length you asked for, and the cut was made anyway.
4. **Watch** `preview.mp4` in that folder. It is inside `.siftcut`, in your footage folder, which Finder hides until you
   press ⌘ + Shift + . (full stop).
5. **Open the timeline.** Resolve: Workspace → Scripts → **SiftCut import …**. Final Cut Pro: File → Import → XML →
   `timeline.fcpxml`. You should see your clips on a timeline you can edit.

Stuck? [Common errors](#9-common-errors), or [tell us where](https://github.com/ouyowu/siftcut/issues/new/choose).
What was tried, and in which editor: [tested.md](tested.md).

## 1. Install (once)

SiftCut has no installer app yet: you install it once in Terminal, the Mac's own command window.

1. Open Terminal: press ⌘ + Space, type `Terminal`, press Return.
2. If this Mac has never had **Homebrew** (the tool that installs the others): open [brew.sh](https://brew.sh), copy
   the one install line shown there, paste it into Terminal and press Return. It may ask for your Mac password; nothing
   shows on screen while you type it. A line has finished when the text stops and the prompt (the line ending in `%`)
   is back. If Homebrew ends with "Next steps" and a few commands, paste those too.
**The short way** is a built package, three lines. Paste them **one at a time**, pressing Return after each and
waiting until it finishes (`whisper-cpp` is only needed for videos with speech):

```sh
brew install node ffmpeg whisper-cpp
npm install -g https://github.com/ouyowu/siftcut/releases/download/v0.1.14/siftcut-0.1.14.tgz
siftcut doctor
```

That is all: `siftcut` now works in every Terminal window, so skip steps 3 and 4 and go on to section 2. To update
later, paste the second line again with the new version number in both places of the address. So far this has only
been installed on macOS, with Node 22 (under ten seconds, about 490 MB on disk). It was also installed with the Node that Homebrew gave on 2026-12-27 (Node 26), and a montage of generated clips was cut to music with it; real footage, speech, the review page and the first download of the models were not run on Node 26.

**Or from source** (steps 3 and 4), to follow the newest changes or to change the code:

3. Paste these lines **one at a time**, pressing Return after each and waiting until it finishes:

```sh
brew install git node pnpm ffmpeg whisper-cpp
git clone https://github.com/ouyowu/siftcut
cd siftcut
pnpm install
pnpm siftcut doctor
```

`pnpm install` ends with a warning about ignored build scripts (esbuild, onnxruntime-node, protobufjs). That is not
an error: SiftCut runs without them.

4. Only after installing from source (with the package, `siftcut` already works and these lines would break it).
   Still in the same window, paste these two lines. From then on you can type `siftcut` in any Terminal window, as the
   rest of this page does (they are for zsh, the Mac's default; with bash use `~/.bashrc`):

```sh
echo "alias siftcut='\"$PWD/node_modules/.bin/tsx\" \"$PWD/packages/cli/src/index.ts\"'" >> ~/.zshrc
source ~/.zshrc
```

Without step 4 the next command answers `command not found: siftcut`; inside the `siftcut` folder you can always type
`pnpm siftcut …` instead.

On Linux the first line is yours to replace: Node.js 20+, pnpm and ffmpeg from your own package manager, and for
speech `./scripts/install-whisper.sh` (it needs `cmake`, a C++ compiler, `curl` and `tar`, and afterwards
`whisper-cli` on your `PATH` or in `SIFTCUT_WHISPER`). Nothing on this page was run on Linux; what the automated tests
cover there is in [what has been tried](tested.md#on-real-footage).

## 2. Check the tools and choose where files go: `doctor`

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

Three `ok` lines mean you are ready; `whisper` is only needed for videos with speech, so a montage works without it.
The last two lines say where SiftCut writes. Before you set a work folder (below) they read
`models: ~/.cache/siftcut/models` and `analysis: <footage folder>/.siftcut`. Your footage is only read: SiftCut
never changes or deletes it.

- **If you do nothing**, the analysis and the exported files go into a folder called `.siftcut` inside your footage
  folder. Finder hides names that begin with a dot: press ⌘ + Shift + . (full stop) in Finder to see it.
- **To keep your footage folder clean** (this page did), make one work folder and tell SiftCut about it for good:

```sh
mkdir -p ~/siftcut-home
echo 'export SIFTCUT_HOME=~/siftcut-home' >> ~/.zshrc
source ~/.zshrc
```

None of the three prints anything when it works. Run `siftcut doctor` again: its last two lines now name
`~/siftcut-home`.

The models are downloaded once, on first use, each with its size and how far it is: see
[the first run](#the-first-run-downloads-the-models) below.

## 3. Route A: a montage in one command

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60
```

Put your own footage folder and song in place of the two paths. `go` reads the clips directly in that folder, not
those in folders inside it. The easy way: type `siftcut go ` (with the space),
drag the folder from Finder into the Terminal window, type ` --music `, drag the song in, then type ` --length 60` and
press Return. Dragging writes the path for you, spaces included. Typed by hand, a path with spaces has to be in
quotes; otherwise you get `error: too many arguments`.

It runs six steps and prints a heading for each. From the run on 33 clips:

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

This is shortened: the real output also has a line per clip and a line of progress per step, and the folder is written
out in full, beginning with `/Users/…`. The run is from 0.1.3; its last three lines are shown as 0.1.9 prints them. The `✗` line is a clip left out, here a half-second recording
made by accident; the file itself is untouched. `preflight: pass … each one found in its clip` means every piece of the cut
points at a file that exists and a stretch inside it.

If the footage cannot fill the length you asked for, the last lines look different. From three 8-second generated clips
and `--length 60`:

```text
1280x720, 30.000 fps, 5.5s, 2 pieces, 0 to review
preflight: draft (exit code 2): 1 gap open in cut_plan.json; nothing was made up to close them.
Your cut is ready: 5.5 s (you asked for 60 s; the footage is too short to fill it without repeating a shot). Watch …/preview.mp4.
preflight: draft, exit code 2 [short_of_target]
```

The timelines and `preview.mp4` are written all the same, and the list of files is printed as usual. The "gap" is
the missing length at the end, not a hole in the timeline: the timeline is simply shorter. The command ends
with exit code 2, and when you run it as `pnpm siftcut` the last line is `ELIFECYCLE Command failed with exit code 2.`
Nothing is broken: watch the preview, then add footage or ask for a shorter `--length`.

It then says which folder everything is in, lists the files in it, and how to open them. To see them in Finder, copy
the path of the `export` folder from that line and run `open` with it in quotes, for example
`open "/Users/you/siftcut-home/projects/trip-1a2b3c4d/export"`. Watch `preview.mp4` first, then go to
[section 7](#7-open-it-in-your-editor) to open the timeline in your editor. Timed on 0.1.1, the same command took **4 minutes 20 seconds** from start
to finish (the output above is from 0.1.3, which was not timed) and wrote a 60-second `preview.mp4` (12 MB).

- `--aspect 9:16` makes a vertical cut ([section 10](#10-more-commands-as-run)); `--lang zh` prints the messages in
  Chinese (not run for this page).
- Run it again any time: the scan, tags and beat data are reused, and an existing `cut_plan.json` is kept.

### The first run downloads the models

The same command was run again with `SIFTCUT_HOME` pointing at a new, empty folder, so nothing was there yet. It
ended with exit code 0 after 4 minutes 22 seconds, the same as with the models in place: on this connection the
downloads took seconds. That run was made before 0.1.9, when nothing was shown while they came in. Since 0.1.9 each
download says what it is, how big, and how far it is (the percentage is written over in a terminal; in a log file or
an AI client it is a line every ten seconds):

```text
[2/6] What each shot shows (local AI; tagged clips are reused)
Downloading the image model (156 MB, only this once) to ~/siftcut-home/models
  79 of 156 MB (51%)
Downloaded the image model (156 MB).
[3/6] The songs' beats
Downloading the beat model (10 MB, only this once) to ~/siftcut-home/models
Downloaded the beat model (10 MB).
```

The lines above are put together from two real downloads with 0.1.9 (the beat model, and the image model into an
empty folder); a whole first run was not made again. What arrived, as measured on disk afterwards:

| When | Downloaded | Size on disk |
|---|---|---|
| a landscape montage (`go --music`) | CLIP (what a shot shows, 156 MB), the model that tells which way up a picture is (81 MB), the beat model (10 MB) | 247 MB in all |
| a vertical or square montage (`--aspect 9:16`) | the model that finds each shot's subject; the message says "43 MB, only this once" | 43 MB more |
| Mandarin speech (`-l zh` / `--language zh`) | whisper `large-v3-turbo-q5_0` (574 MB; tools that count in 1,024s show 547) and the voice detector (2 MB) | about 575 MB more |

English speech (`base.en`) was not downloaded for this page. Afterwards SiftCut runs offline.

## 4. Route B: a talking video, step by step

**The short way: one command.** Add `-l zh` when the speech is Mandarin (`--lang zh` is something else: it only
changes the language of the messages):

```sh
siftcut go ~/Footage/talk -l zh
```

It scans, then asks what kind of video this is and a few questions about it. Type the number of your choice and press
Return; where a default is offered, Return alone takes it. From a run on four clips:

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

It ends by opening the review page in your browser (section 4.5): check the cut there and click **Export
timelines**. That button writes the timelines but no `preview.mp4`; the page itself is the preview. The first time,
it makes small copies of the clips for the browser before the page opens, which takes a while on a big folder. While
the page is up, Terminal takes no new command: when you have exported, go back to Terminal and press Ctrl+C to stop
it.

**The long way: the same thing step by step.** This is what a script or an AI agent has to do, since nobody is there
to answer the questions. You can skip to [section 5](#5-what-is-in-export) if the one command was enough. The example is four clips, 2 minutes 52 seconds of Mandarin.

### 4.1 Scan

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
Run siftcut transcribe "~/siftcut-home/projects/talk-52af3776/manifest.json", then siftcut plan "~/siftcut-home/projects/talk-52af3776/manifest.json" or ask your AI director to cut it.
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

**With your AI client as the director:** register SiftCut in the client ([section 8](#8-optional-connect-an-ai-client-mcp)),
then tell it: *"Use siftcut to make a rough cut of /full/path/to/Footage/talk."* It reads the brief, each clip's
transcript and contact sheet, and saves `cut_plan.json` through SiftCut's checks. What it sees and what it may write:
[mcp.md](mcp.md).

Either way the result is `cut_plan.json`, a plain file. `siftcut plan ~/Footage/talk --check` validates it after a
change by hand:

```text
preflight: pass (exit code 0): 64 pieces from 4 clips, each one found in its clip.
cut_plan.json: 64 segments, 143.1s.
```

### 4.5 Review

```sh
siftcut review ~/Footage/talk
```

```text
Preparing browser copies in the work folder, reusing current copies...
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

3 minutes 15 seconds for this 2-minute-23-second cut, most of it the preview. `--no-preview` skips the preview;
`--verify-stills` is optional.

**Exit codes** of `export` and `check`: `0` every piece is bound to a file and a valid range; `2` a draft with open
gaps, listed in `preflight.json`; `1` cannot be exported.

## 5. What is in `export/`

The first time, two of them are enough: watch `preview.mp4`, then open `timeline.fcpxml` in your editor (section 7).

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

`export` prints these steps itself, with your timeline's frame rate. The timelines point at your original files, so
leave the footage where it is (and its drive connected), or your editor will show the clips as offline.

- **DaVinci Resolve on a Mac, one click:** in Resolve choose Workspace → Scripts → **SiftCut import
  \<folder\>-\<id\>** (your footage folder's name with an 8-character id after it). It makes a new project, imports
  the timeline and adds its markers and the LUTs your clips need. It has been tried in the free version of Resolve
  (21.2.1). It first saves the project you have open; if Resolve asks for a name and you cancel, nothing is imported.
  More in [export.md](export.md). The rejects timeline is not part of it: import `rejects.fcpxml` by hand when you
  want it. If HLG or log clips look blown out or flat afterwards, see [FAQ 6](faq.md).
- **DaVinci Resolve by hand** (Windows, Linux, or if you prefer): new project at the frame rate printed (here
  25.000 fps), File → Import → Timeline → `timeline.fcpxml`. For the markers, right-click the timeline in the Media
  Pool: Timelines → Import → Timeline Markers from EDL → `timeline-markers.edl`.
- **Final Cut Pro:** File → Import → XML → `timeline.fcpxml`.
- **Premiere Pro:** File → Import → `timeline.xml`. **Not tried in Premiere yet.** If you try it, please report how
  it went: <https://github.com/ouyowu/siftcut/issues>, "Editor import report".

## 8. Optional: connect an AI client (MCP)

**You can skip this whole section.** Everything above works without it. It is for people who already use an AI tool
in Terminal (Claude Code, Codex CLI, Gemini CLI) and want it to choose the shots; the chat websites of those
companies cannot do this.

The server is SiftCut itself started with `--mcp`, over stdio. **If you installed the package**, there is no
`siftcut` folder: wherever a command below has `<repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp`,
write `siftcut --mcp` instead (for Claude Code: `claude mcp add --scope user siftcut -- siftcut --mcp`). The package's
server answered the same way when started by hand; registering it in a client this way has not been tried yet.
**If you installed from source**, put the full path of your
`siftcut` folder in place of `<repo>`: in Terminal, `cd` into that folder and type `pwd` to see it (it must be written
out from `/Users/…`; the short form `~` does not work here). Started this way on 2026-12-27 it answered as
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
| `command not found: siftcut` | installed the package: the `npm install -g` line did not finish. Installed from source: the alias of section 1, step 4, is not set in this window | package: paste the `npm install -g` line again and read its last lines. Source: do step 4, or type `pnpm siftcut …` inside the `siftcut` folder |
| `error: too many arguments for 'scan'. Expected 1 argument but got 4.` (or for `go`) | a folder path with spaces, typed without quotes | drag the folder into Terminal, or put the path in quotes |
| `--preset is required when not running interactively. Brief unchanged. Recommended preset: explainer (siftcut presets lists them all). Replace each <…>, then run:` and a `siftcut brief …` command with every required field | `brief` was run where nobody can answer (a script, an agent) | replace each `<…>` in the printed command and run it |
| `missing subject: Where / what this vlog is about  (--set subject=...)` | the preset has a required field | add the `--set` it names, once per field |
| `error: No edit_brief.json in …. Cut plan unchanged. Run siftcut brief "…/manifest.json" first.` | `plan` before `brief` | run `brief` |
| `error: …/cut_plan.json already exists. Your cut is unchanged. To replace it, run siftcut plan "…/manifest.json" --force (backs up the current cut to cut_plan.backup.json).` | a cut exists; SiftCut never replaces it silently | keep it, or `plan --force` |
| `verify stills: no preview.mp4 there yet` | `check` before any export | `siftcut export --verify-stills` |
| `warning [cut_check] 2 of 40 cuts may clip speech` | a cut lands on sound | listen at the times under "Cut check" in `decisions.md`; lengthen that pause on the review page |
| `REJECT:misfire no-audio` beside a clip in `scan` | a clip of a fraction of a second | nothing: it is marked, not deleted, and is on the rejects timeline |
| the first run seems to hang | a model is downloading; since 0.1.9 a line says which and how far | wait; it happens once per model |
| Gemini: `Cannot modify settings in an untrusted workspace` | project scope in an untrusted folder | use `--scope user` |

## 10. More commands, as run

Run on 2026-12-27 on the same 33 clips, after the montage of section 3, at commit `441eea0`. All ended with exit
code 0.

| Command | Time | What it wrote or printed |
|---|---|---|
| `siftcut montage ~/Footage/trip --length 30 --aspect 9:16 --force` | 17 s (with the 43 MB download) | `11 shots from 8 clips (of 60 usable shots), 30.0 s`; the previous cut saved as `cut_plan.backup.json` |
| `siftcut export ~/Footage/trip` (that vertical cut) | 15 s | a 2160x3840 timeline, `preflight: pass`, the same set of files as in section 3, a 720x1280 `preview.mp4` |
| `siftcut find ~/Footage/trip "food on a table"` | 2 s | ten moments, best first, as `score  clip  time` (for example `0.297  DJI_20250301145421_0065_D  1:02.0`) |
| `siftcut find ~/Footage/trip 美食` (a tag's Chinese name) | 1 s | the same kind of list |
| `siftcut tag ~/Footage/phone` (three iPhone clips) | 2 s | one line per clip (`IMG_1392  talking to camera, close-up`), `content.json` |
| `siftcut organize ~/Footage/trip` | 4 s | `organize.fcpxml` for Final Cut Pro, and the minutes under each keyword (`wide 6.2 min`, `food 2.5 min`, a day each); `33 clips; rejected 3.8 min, favourite 0.8 min (what the cut uses)` |
| `siftcut color detect ~/Footage/trip` | 49 s | one line per clip (`DJI OsmoPocket3  Standard (Rec.709, not log)  (looks standard)`), `color.json` |
| `siftcut color balance ~/Footage/trip` | 44 s | each shot's gains, `balance.json`, one LUT per shot in `color/luts/balanced/` |
| `siftcut catalog ~/Footage/trip` | 37 s | `33 clips, 18 minutes, 2 contact sheets` in `series/sheets`, `series/catalog.json` |
| `siftcut catalog ~/Footage/trip -l zh` | 87 s (with the download of about 575 MB) | the same, with the first words of each clip beside it |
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
times. That is whisper inventing words over noise; the catalogue showed it as said. This was seen before 0.1.2, which made
`catalog` drop looped whisper text; the run has not been repeated since, so still check.

## What this page did not try

How the page was made: every command was run on 2026-12-27 on an Apple M5 Pro, on real 4K travel footage (33 clips,
8.8 GB, DJI, Mandarin speech), at commit `e3e66e4` (sections 3 to 9) and `441eea0` (section 10); the alias, the
`SIFTCUT_HOME` lines, the path with spaces and the one-command talking video were run again at `7a026be`. The output
shown is what the command printed, with folder paths shortened to `~/Footage/…` and `~/siftcut-home/…`. The Mac was
busy with other work, so on an idle Mac no run should take longer than the times given; nothing was timed on another machine.

Not tried:


- Importing the exported timelines into DaVinci Resolve, Final Cut Pro or Premiere Pro. The two FCPXML / XML files
  were only checked to be well-formed XML. What has been imported, and when, is in the README's
  [table of what has been tried](tested.md#on-real-footage); Premiere has never been tried.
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
