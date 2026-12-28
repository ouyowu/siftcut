# Changelog

What changed in each tagged build. The release pages on GitHub carry the same notes and the install package:
https://github.com/ouyowu/siftcut/releases

## 0.1.16 (2026-12-28)

- **Osmo Pocket 4P:** D-Log is read from the file and converted with DJI's published formula, no LUT to download and
  nothing to set. Before, these clips were left as "unknown". Projects made before are detected again by themselves.
- **DJI D-Log 2:** built in, from DJI's own published transform.

Not tried: a D-Log 2 clip of our own.

## 0.1.15 (2026-12-28)

- **`--pace relaxed | standard | tight`** for a montage (`go --music` and `montage`): how long the shots hold. The cuts stay
  on the song's beats; `standard` is what you get without it.

## 0.1.14 (2026-12-28)

- **DJI colour mode, read from the file:** Osmo Pocket 3, Nano, 360 and Action 6 write how a clip was shot into their own
  data track. SiftCut now reads it: normal, HLG or D-Log M, nothing to set. Flat scenes shot in normal colour are no
  longer taken for log: of 323 such clips from a Pocket 3 and a Nano, 230 were left as "unknown" before, none now.
  Projects made before are detected again by themselves. D-Log M still needs DJI's LUT to be converted.
- **`go --look <id>`:** a colour look on the whole cut in one command, with or without `--music`. It is in the preview, on
  the review page and in the LUTs for DaVinci Resolve; `color-balance.ccc` / `.edl` hold the balance alone.
  A look saved earlier with `color detect --look` now shows there too; `--look none` takes it off.

Not tried: a D-Log M clip of our own (the number that means D-Log M comes from other projects' published findings), and
a cut with a look inside DaVinci Resolve.

## 0.1.13 (2026-12-28)

- **Chinese subtitles:** when whisper writes a long stretch of Mandarin without punctuation, a line no longer ends with
  a word that only leans on the next one ("不是AI很 / 厉害", "测试没 / 抓到"). Without punctuation or pauses to go by,
  a line can still end in the middle of a phrase.

## 0.1.12 (2026-12-27)

Chinese subtitles that broke inside a number, and a field that got lost.

- **Chinese subtitles:** a line no longer ends inside a number, a decimal or a dotted name. "1,000元" near the end of a
  line came out as "1" and "000元", without its comma; "Node.js" and "example.com" could come apart the same way.
- **Transcripts:** where whisper times "Node." and "js", or "3." and "5公斤", in two pieces, the dot no longer ends the
  sentence. Footage you transcribed before keeps its old sentences until you transcribe it again.
- **Cut plan:** a field inside `params` that SiftCut does not know is kept through edits. Listed under "Known" in the
  notes of 0.1.10 and 0.1.11.
- **Getting started:** where the models are kept, and what to look at first when a command fails.

## 0.1.11 (2026-12-27)

What a first run says, and one hole in the rejects timeline.

- **`go --music`, footage too short:** the last lines now begin with the result ("Your cut is ready: 35.1 s (you asked
  for 60 s; ...)") and which file to watch. The exit code is still 2 and `[short_of_target]` is still printed, now at
  the end of the last line instead of the start.
- **`go --music`, run again:** an existing cut is still kept. When this run asked for another length, shape or song, the
  last lines say which options were not used and give the two commands that recut and export.
- **`brief` where nobody can answer** (a script, an agent): it prints one command with the recommended preset and every
  required field, instead of naming them one failed run at a time.
- **Rejects timeline and `decisions.md`:** a stretch you left out is on the rejects timeline also while another stretch
  of the same clip still plays in the cut. Listed under "Known" in the notes of 0.1.10.

Tried: the package installed into an empty folder with an empty home folder (macOS, Node 22), and a montage of 12 real
clips with its models downloaded: too short, then run again with another length, then the two commands it printed. On
that cut, one of two stretches of a clip left out: it is on the rejects timeline. The printed `brief` command, filled
in, on one real talking clip.

Not tried: a talking cut to its end with this build (only the `brief` step changed); importing this build, or its rejects
timeline, into DaVinci Resolve, Final Cut Pro or Premiere.

## 0.1.10 (2026-12-27)

- **Review page:** where the same spoken line is in the cut twice, moving the second one up beside the first could move
  the selection to another line, and D then left that one out. Listed under "Known" in the notes of 0.1.9. The
  selection no longer goes to a line that was in the list before.
- **Subtitles and transcripts:** a number, a time or an address that whisper timed in pieces is written as one
  ("1,000", "10:30", "https://a.com"), with no space put into it. A space whisper did write after punctuation stays in
  a Chinese line. **A transcript made before 0.1.10 keeps its text and its subtitles as they were;** transcribe again to
  get the new spacing.
- **Subtitles:** a phrase that just fills the line is no longer broken in two by the space after it.
- **Getting started** begins with a first run in five steps, in English and Chinese, and there is a short form for
  telling us where a first run got stuck: https://github.com/ouyowu/siftcut/issues/new/choose

Tried: the package installed into an empty folder with an empty home folder (macOS, Node 22); then, from those five
steps, a montage of 12 real clips with its models downloaded, and a talking cut of 3 real Mandarin clips (the speech
model was already there), both to the exported timeline and preview.

Not tried: the selection fix in a real browser (its test runs the page's own script); a real recording in which whisper
splits a number; importing this build into DaVinci Resolve, Final Cut Pro or Premiere.

## 0.1.9 (2026-12-27)

What the reviews of 0.1.4 to 0.1.8 found, fixed: a shot or a line left out comes back where it was; a first run
says what it downloads and how far it is.

- **Review page, a shot left out and kept again (corrects 0.1.8).** The notes of 0.1.8 said "Brought back straight
  away it is in its old place". That did not always hold: where the cut's order was not the footage's, the shot came
  back elsewhere; a chapter that began at it stayed on the next shot; of two shots of one clip only the last was
  remembered; a shot with a dissolve that no longer fitted could not be brought back at all. **In a montage,** every shot
  now has a line in one table of places, in the cut or left out. Leaving a shot out and keeping it again only marks
  its line, so however many shots go and in whatever order they come back, each is where it was; moving a shot moves
  its line and nothing else. A chapter belongs to the shot it began at and goes where that shot goes, also when two
  chapters have the same title. A dissolve that does not fit beside its new neighbour is a hard cut for the time
  being, its line says so, and it comes back by itself once it fits. Where one stretch of a clip is used twice, the
  line you pick is the one that goes or comes back. After the AI director replaces shots (`replace_shots`), the
  shots you had left out in the review page are still in the list and can be kept again.
  Checked on a real 150-second montage (51 shots, 4 chapters, 6 dissolves): each shot alone, 51 times; two shots in
  either order, 286 ways; and 150 runs of up to 25 random steps of leaving out, keeping and moving, 3750 steps in
  all, each compared with a model of what should happen: no difference. In the tests, 400 made-up cuts of 14 steps
  each, and 12 runs through the real MCP tools.
  **In a talking cut** a line you leave out now keeps its line on the same table, so kept again it is where it was
  in the cut, also if you had moved it, with the chapter that began at it and its dissolve. In 0.1.8 it went back to
  where it was recorded, and its chapter stayed with the next line. Checked on a real talking project (162 lines, 108
  of them spoken, 4 dissolves, three chapters added to a copy for the check): each spoken line alone, 108 times; two
  lines in either order, 138 ways; a line moved, then left out and kept, 120 ways; a third line moved while two are
  out, 79 ways; a chapter's first line, 3 ways. No difference. A line the rules or the AI director did not choose has
  no line on the table: kept, it goes after the line recorded before it, as before. A chapter all of whose lines are
  left out is not shown until one comes back.
- **Shots left out by 0.1.8:** several left out of one gap came back in the order they had been left out, so
  neighbours were swapped. They come back in the order of recording, which is the order the list shows.
- **After the AI director replaces shots (`replace_shots`):** a shot kept again afterwards went to the wrong place
  and its chapter to the wrong shot; a dissolve the new footage left no room for was deleted for good. The table is
  kept in step now, and such a dissolve is held back and returns once it fits; the tool's answer says so.
- **Several edits in one `edit_cut` call:** after the first edit, the keys of the later ones could name other lines.
  Each key now means the line it named when the call began, and an error says which edit of the batch it is about.
- **Review page, while it plays:** after a reload that showed another cut, the page went on playing the old queue,
  so what played was not what was selected. It stops and says "Stopped: the cut has changed."
- **Review page, export:** an export while the cut was being changed could write a cut the page never showed and
  call it a pass. An export reads the cut once and writes that cut, or nothing.
- **A left-out shot's fields changed by hand** in `cut_plan.json` (its reason, its frame position) were overwritten
  by the table's copy. The file's own values are kept.
- **Review page, words and keys:** what is left out is called "left out, nothing deleted" (it was called "kept" in
  one place); a line to check has one name, "to check"; after an export the folder is named; commands are in quotes;
  an empty cut is told from filters that hide everything; Ctrl+Z is shown beside the Mac's key. The page can be used
  without a mouse: the strip's pieces and a contact sheet's frames are buttons with names, every button says which
  line, take or pause it is for, and after a redraw the keyboard is on the same button. Red on a selected line was
  4.44:1 against its background and is 5.23:1; on the strip a line to check is striped, not only red.
- **A cut plan with the table of places in it cannot be opened by 0.1.8 or earlier.** Those say `… is not a valid cut
  plan` (the file is not touched). The table is written by an edit in the review page or by `edit_cut`, and by
  `replace_shots` only when a dissolve is held back or the table has a left-out line or a chapter; a cut plan 0.1.9
  has made or exported without any of these has no table, and 0.1.8 opens it. From this build on, a cut plan
  with a field at its top level that the program does not know is said in words: `… has a field this version of SiftCut does not know: "…".
  File unchanged.`, with what to check if you edited the file by hand, and the command to update if you did not.
- **Subtitles in English had lost the spaces between words** ("Hello,mynameisSam"), in every build so far. They are
  back: on 112 sentences of two real projects the subtitles read as the transcript does, where 19 did before. In
  Chinese lines, two numbers said one after the other no longer run together (89 and 59 read as 8959).
- **Review page, two pages or a cut changed elsewhere.** Two pages that each left out "the first shot" took out the
  first two, and an old page could export a cut it never showed and say "pass". A change, an undo or an export is now
  for the cut the page shows: if that is no longer the cut (another page, the AI director, `siftcut plan`), nothing is
  done, and the page says so and shows the cut as it is.
- **Review page, which line is selected after the cut changed elsewhere.** The page could select another line by itself,
  and D would then leave out a line you had not chosen. A line now stays selected only if the same stretch of footage is
  in the new cut exactly once; otherwise no line is selected, D does nothing, and coming back to the window selects none.
- **Review page, D on a hidden line.** A line the filter boxes had just hidden could still be left out with D. A
  filter now moves the selection to a shown line, and the keys act only on a line that is shown.
- **What you will see differently:** a shot left out while other shots of its clip still play now stays in the list,
  as a line of its own with its own stretch, and can be kept again (it used to disappear; only Undo brought it back).
  A page whose cut is out of date asks you to look again before it does anything.
- **Lessons:** a program that came back after more than 30 seconds could write its old copy of `lessons.json` over
  another's change. A lock now names its holder and is renewed while its holder lives; a writer that is no longer the
  holder writes nothing.
- **`music`** replaced a `music.json` beside a footage folder that had never been scanned. It checks first.
- A file given where the footage folder is meant, or a folder named `manifest.json`, is said in words.
- **Model downloads:** each one says what it is, how big, that it happens once and where it goes; while it runs, how
  far ("79 of 156 MB (51%)": written over in a terminal, a line every ten seconds elsewhere); and when it is there.
  In English and Chinese. The model that tells which way up a picture is had no message at all.
- **Progress lines** say what is being done and to what: `tagging clip 3 of 19: <file>`, no longer `3/19`. With
  several songs, each one's analysis is announced.
- **Output that changed its form** (for anyone who reads it with a script):
  - `color detect`: four or more clips with the same answer are one line; a clip that needs your choice is still
    listed on its own.
  - `color balance`: first one sentence (how many shots were adjusted, how many left and why), then the adjusted
    ones; the gains are named as multipliers of red, green and blue; the film's medians are no longer printed.
  - The end of an export: one line with the folder (`Everything is in …/export`), then one line with the file names.
    It was a line per file, each with its full path.
- The preflight line counts `pieces` and `clips` ("4 pieces from 4 clips, each one found in its clip"), where it said
  segments, files and "bound". `siftcut compare`'s hint carries its arguments; the tag list shows file names.
- Tests: a run that passed every test could still end in `[vitest-worker]: Timeout calling "onTaskUpdate"` and exit
  code 1, when a test file ran commands one after another for over a minute. Each test now gives way to the event
  loop once.
- Docs: the README is shorter; the montage's steps are in `docs/montage.md`, the record of what was tried in
  `docs/tested.md`.

Known, not fixed in this build (both were so in 0.1.8): a field inside a cut plan's `params` that SiftCut does not
know is dropped without a word at the first edit, and Undo does not bring it back; only an unknown field at the top
level of the file is refused with the message above. And while another stretch of the same clip still plays in the cut, a stretch you left out is missing
from the rejects timeline, and `decisions.md` can say "Nothing was dropped".

Known, found in the last review and not fixed in this build: where the same spoken line is in the cut twice, moving the
second one up until it is next to the first can move the selection to another line, and D would then leave that one out.
Look at which line is selected before pressing D; Undo brings the line back. And when another page has just left out the
line you are leaving out, your first D is refused and a second D keeps it again.

Not tried: the review page with a screen reader, or its dark colours by eye; the talking project in a browser (the
edit functions were called, the page was not clicked); a spoken line in two pieces, for what was on its second
piece; an import into an editing program, for the chapters, the dissolves or the subtitles; bringing back shots
that an earlier build left out (those return to where the list shows them, after the last kept shot recorded before them); a cut whose order another
program changed, beyond two tests; the note that a dissolve is held back, in a real browser; Korean subtitles; a process
really stopped while it holds the lessons lock (a test stands in for it); a cut changed from
outside while a real browser has the page open (the server's tests only); the chapter markers in an editing program;
a slow or broken connection; the speech models' downloads (only the beat, image and orientation
models, 10, 156 and 81 MB, were really downloaded); a Windows terminal. The Chinese messages were not read by a native reader.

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
