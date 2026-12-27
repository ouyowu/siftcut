# Changelog

What changed in each tagged build. The release pages on GitHub carry the same notes and the install package:
https://github.com/ouyowu/siftcut/releases

## 0.1.8 (2026-12-27)

A shot brought back in the review page comes back as it was; chapters follow their shot; locks that two programs
reach for at once.

- **Review page, montage:** a shot left out with D and brought back with D came back as the whole clip, not the
  stretch it had been. On a 30-second cut of real footage the first shot went from 2.5 s to 5.3 s, the cut to 32.8 s,
  and eleven cuts left the beat. A shot brought back now returns with the same in and out points. Brought back straight
  away it is in its old place; after other edits it goes after the kept shots listed before it. Shots left out before
  this version still come back whole. Undo was never affected.
- **Chapters** were kept by the number of the shot they began on, so leaving a shot out or moving one put them on
  another shot, in `chapters.txt` and in the timeline's markers. A chapter follows its shot now, or the next one
  still in the cut.
- **Saving a cut:** a lock left behind with a file in it (Finder's `.DS_Store`) could not be taken over; two
  programs taking over the same old lock at the same instant could both go on; a first save left the plan under two
  names for a moment; on a disk that cannot link, a failed copy could remove a plan that was already there; a real
  disk error was reported as "another save in progress". Each has a test that fails without the fix.
- **Series:** when the clean-up after a rolled-back save fails, both errors are reported and the next save can
  still run.
- **`--lang zh`:** 误触 for one thing throughout, full-width punctuation, the colour adjustments ("曝光 +0.15 档，调暖")
  in Chinese.
- The model sizes the program prints match the files (81 MB, about 156 MB).

Known: three ways to tell a subtitle credit from a sentence about subtitles were compared (`chinese.test.ts`); the
rule in use is unchanged until one is chosen on real transcripts.

Not tried: the chapters fix on real footage; a shot brought back after other shots took its place, on real footage;
an import into an editor.

## 0.1.7 (2026-12-27)

An edit in the review page no longer turns a draft into a pass; one Chinese word for one thing; four fixes from a
fourth read of the code.

- **A draft stayed a draft only until the first edit.** A cut asked to be a length (`montage --length`, `go --music
  --length`) lost that length at the first edit in the review page. The gap "shorter than asked" went with it, so the
  next export of the same short cut said `pass` instead of `draft`. An edit keeps the length now. (Found with a cut
  plan changed by hand; the run through the real steps is being repeated.)
- **`--lang zh`:** one word for one thing, 55 wordings in all. What a preflight leaves open is a 缺口, no longer
  待核对 like the lines to check; a montage draft is a 粗剪, not a 成片; "没有达到目标时长 60 秒" for what read
  as "60 seconds short"; an unknown colour profile is no longer "which Log". 达芬奇, 项目, 素材, 转写 throughout.
  Resolve's menu names stay in English as its window shows them, with the Chinese beside them:
  `File（文件）→ Import（导入）→ Timeline（时间线）`. The Chinese in brackets was not compared with the program's
  Chinese interface. The stills check, the labels of warnings and gaps and the brief's summaries are Chinese now; the
  text after a label still comes from the core, in English.
- **A folder that is not there, or was never scanned,** is said the same way, in words, by transcribe, tag, brief,
  takes, organize, compare, color detect / balance / apply and catalog. They said `ENOENT`. export, check, review,
  plan, montage, find and music keep their own wording.
- **Review page:** an edit no longer leaves the selection on a hidden line; a first load that failed offers "Try
  again"; a button keeps the keyboard focus when the list is drawn again; the plan's problems are listed one by one.
  O marks a line to check as OK; Export cannot be clicked twice.
- **Transcripts:** a subtitle credit whisper made up ("中文字幕:CM 李宗盛") stayed when it followed a sentence that
  ended in punctuation, or Latin text. It is taken out now.
- **Lessons:** a lessons folder that cannot be written was reported as "being changed by another SiftCut program".
  Only a lock that is held is reported so; anything else is said as it is.
- **Scan:** when the LUT that HDR clips are measured with could not be made, for a reason other than a full disk or a
  link, the scan finished with every HDR clip left out and a warning each. It stops now.
- **Export:** a folder given where the manifest should be no longer counts as a project to write into.

Known: when whisper gives the words one by one, a sentence that talks about subtitles ("今天教大家做中文字幕：第一步")
loses "中文字幕：" as if it were a credit. The words alone do not tell the two apart; the rule is not settled.

Not tried: the Chinese menu names in Resolve and Final Cut Pro; the Chinese by a native reader; a real phone. The
subtitle-credit fix on real whisper output, only on word lists written for the test.

## 0.1.6 (2026-12-27)

The review page's keys, phone width and errors; a command with nothing to work on writes nothing.

- **Review page, keys:** a click on a filter checkbox no longer leaves every shortcut dead (Space still ticks the
  box); up and down move over the lines the filters show, not onto hidden ones; T goes through all the takes of a
  line, where it used to go back and forth between the first two.
- **Review page, narrow screens:** under 600 px a line's words are no longer squeezed beside its buttons: one column,
  a take's buttons on a row of their own. A strip of more than 60 lines has no gaps.
- **Review page, errors:** a server that is gone, an answer that is not JSON, a click during a save, a clip or contact
  sheet that will not load, a first load that fails: each is said. Before it was "Failed to fetch", or nothing.
- **Music:** `music` no longer fetches the beat model before finding that the song, or the scan, is not there.
- **Nothing left behind:** a test runs every command that takes a footage folder (17 of them) on a folder that is not
  there and on one never scanned; nothing may be written. Only `music` had left something.
- `scripts/review-browser-check.mjs` drives the review page in headless Chrome against a real `siftcut review`. It is
  not part of the test suite.

Not tried: a real phone or touch; a screen reader; sound; a project of hundreds of lines. The page's sentence for a
draft and four of the error messages were not brought up in a browser.

## 0.1.5 (2026-12-27)

What a re-review of the third audit round had left open.

- **`export --lang zh`** was an unknown option; `export` takes `--lang` now, like the other commands.
- **Chinese messages:** with `--lang zh`, `export`, `scan`, `review`, `go` and `montage` say what the English says.
  Lines that were left in English, or said less than the English, are filled in.
- **Series:** a save that fails and cannot put everything back says both in one message: why it failed and what is
  still out of place. Backups carry their file's name.
- **Plans:** when a save is refused because another one holds the lock, the message says the lock is a folder, how old
  it is, and that it is taken over after 30 seconds. Releasing the lock can no longer replace the error of the save.
- **Lessons:** `lessons.json` is one file for every project. Saving, retiring and counting lessons now happen under
  the same kind of lock, waiting up to five seconds for another program instead of losing its change.
- **Messages that say what to do next:** a footage folder that is not there is said in words, before anything is
  written (`scan`, `go`); a review-page port below 1024 that cannot be opened offers `--port 0`; a request the review
  page refuses is told which address to open.
- **Nothing written where there is no cut.** `export` and `check` used to write `export/preflight.json` before saying
  that there was no manifest or no `cut_plan.json`. With a mistyped folder name that left an `export/` folder in
  whatever directory the command was typed in (0.1.4 and earlier). Now nothing is created; a plan that is there but
  invalid still gets its `preflight.json`.
- **Review page:** after Export timelines it says whether the cut passed its preflight or is a draft, what is still
  open and where it is listed. Before, only the command line said so (exit code 2).
- **Chinese messages, the rest:** the warnings of a montage, and a footage folder that is not there.
- **Export:** says when `timeline.otio` carries shots without the place's own sound (OTIO has no volume);
  `timeline.fcpxml` has it.
- **AI director (MCP):** the guides say to look at every chosen stretch before saving, name the three things that make
  an episode's save refuse a keep, and give the montage a list of its own; after an export the user exports again
  (there is no export tool).

Not changed: a failed `--verify-stills` check is a warning and leaves the exit code as the preflight set it.
Not verified: the Chinese was not read by a native speaker; the review page's new sentence was not looked at in a
browser; the new guides were not run with an AI client. No real footage and no import into an editor for this build.

## 0.1.4 (2026-12-27)

What a re-review of the second audit round had left open.

- **Plans:** a save that is killed while it holds the lock no longer blocks every later save: a lock older than
  30 seconds is taken over. In 0.1.3 the `cut_plan.json.lock` folder had to be removed by hand.
- **Plans:** a first save puts the finished file in place whole. A copy that ran out of space used to leave half a
  `cut_plan.json`, which blocked every later save. "Already exists" now names both ways to replace it: `--force`, and
  `replace: true` from the AI director.
- **Scan:** a problem with the file used to measure HDR footage (it is a link, or the disk is full) stops the scan.
  It used to leave every HDR clip out of the manifest without saying so. `manifest.json` is written beside the old
  one and then swapped in.
- **Review page:** `review --port 80` accepts its own address with or without `:80`.
- **Speech:** a sentence that talks about subtitles ("…中文字幕：第一步…") is kept. The made-up credit is dropped only
  where a phrase begins with it.
- **Export:** `--fps 15.0` is accepted; rates below 1 and above 240 are refused. Two touching stretches of one take
  keep their own framing.
- **MCP:** `get_catalog`, `get_montage` and `look` refuse a misspelt argument, like the tools that write.
- **Messages:** which kind of link was refused; "regenerate" when a media folder is gone. A models folder pasted
  with spaces around its path is read correctly.

Known: when a dead lock is there and two programs save in the same instant, both can take it over. Not tried: an
import of this build into an editor; the fallback for disks without hard links (exFAT) on a real disk.

## 0.1.3 (2026-12-27)

A third audit round.

- **Plans:** two programs saving `cut_plan.json` at once (the review page and an AI client, or two clients) can no
  longer overwrite each other: the second is told to reload and retry.
- **Series:** a save that fails part-way puts back what it had replaced.
- **Messages:** `go`, `scan`, `export` and `montage` end by saying what was written, what was left alone and the
  command to run next. `scan`, `review` and `go` take `--lang zh`.

## 0.1.2 (2026-12-27)

A second audit round. Every fix was reproduced in a test before it was changed.

- **MCP:** tools that write now refuse arguments they do not know. `edit_cut` with `check_only` (instead of
  `checkOnly`) used to save the edit.
- **Plans:** saving an edit needs the plan it began from; without it, `cut_plan.json` used to be overwritten unchecked.
- **Scan:** a mistyped footage folder is no longer created, and an empty or failed scan keeps the old manifest.
- **Speech:** two bracketed sound tags in one line no longer swallow the words between them. Transcripts are made
  again once after this update.
- **Export:** adjacent songs share a frame boundary (the audio track ran one frame longer than the picture).
- **Review page:** works on port 0 and 80; two edits arriving together keep both undo steps.
- **Command line:** negative lengths, fractional thread counts and the like are refused before anything is read.
- A required question in `go` says how to leave; `catalog` drops looped whisper text.
- `montage --length` and MCP `make_montage` say their default: all the songs, one after another.
- `pnpm siftcut` runs through `node --import tsx`.

Not tried: an import of this build into DaVinci Resolve, Final Cut Pro or Premiere; real speech for the whisper cases
(they are tested on recorded whisper output); an external drive; Linux beyond what CI runs.

Tests: 935 pass on generated footage (macOS, Node 22).

## 0.1.1 (2026-12-27)

The code reports the same version as the tag, and there is a package that installs without cloning (a `.tgz` on the
release page; not on the npm registry).

- Getting started, in English and Traditional Chinese, with every command run on real footage: what the first run
  downloads (about 250 MB for a montage), vertical cuts, tags, organize, colour, catalog.
- The README opens with install and the first command; docs corrected against the code in 24 places; five help texts
  fixed.
- A comparison with eleven other rough-cut tools, from each maker's own site: https://www.siftcut.app/compare/

Not tried: importing this build into DaVinci Resolve, Final Cut Pro or Premiere (earlier builds were imported into
Resolve 21 and Final Cut Pro 13; Premiere never); Windows. The package was installed on macOS with Node 22 into a
local folder; `-g`, Node 20 and other systems were not tried.

Tests: 891 pass on generated footage (macOS, Node 22).

## 0.1.0 (2026-12-27)

First tagged build. It runs from source.

- Plans are saved safely: `cut_plan.json` is written to a temporary file and renamed, and an edit from the review page
  or an AI client is refused if the plan on disk changed in the meantime.
- SiftCut refuses to write through symlinks or hard links in its work folder, so a linked cache path cannot overwrite
  an original.
- Folders with `%` in their path no longer break thumbnails, contact sheets and seam pictures.
- A clip whose audio runs longer than its picture is laid out by the picture's length.
- Markers at the very end of a timeline stay inside it.
- whisper falls back to the CPU when the GPU backend aborts.
- The review page only answers requests from its own address.
- Speech: lines are only kept where a voice is actually heard (Silero VAD); the AI director can look at four pictures
  of each stretch it chose before saving.

Tried: DaVinci Resolve 21 (a 200-clip, 84-minute, 45 GB trip imported with cuts, dissolves and song in place; 38 of 38
markers and 164 of 164 reject markers through the marker EDL); Final Cut Pro 13 (imports; colour only partly checked).
Not tried: Premiere Pro. 50 4K clips (16.5 minutes) went from scan to export in 5 min 42 s on an Apple M5 Pro; other
machines are not measured.

Tests: 891 pass on generated footage (macOS, Node 22).
