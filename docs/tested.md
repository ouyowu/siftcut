# What has been tried, and what has not

SiftCut is early. This page holds the whole record; the [README](../README.md#status) keeps a short table of it.
What changed in each build, and what was not tried for that build: [CHANGELOG.md](../CHANGELOG.md).

## On real footage

| | Tried on | Result |
|---|---|---|
| Montage cut to music (`go --music`) | a Japan trip: 200 clips, 84 min, 45 GB | imported into DaVinci Resolve 21: cuts on the beat, dissolves and song in place |
| Talking vlog with B-roll, teaser and music bed (AI director) | two 10-minute episodes of the same trip | imported into Resolve: clips, B-roll, titles, fades |
| Shot search and tags (`tag`, `find`): **Beta** | 50 frames sampled from the Japan trip, judged by eye | top tag fits 35 of 50: food, rooms, streets, night, animals right; arcades, toys, expo booths, signs fall back to the nearest tag. The "unusable" score (**Experimental**) flagged 10 of them, none really unusable, so it only lowers a shot's chances |
| Review page (`review`) | the first 10-minute episode: 225 lines, 74 clips | keep, leave out, move, swap take, pauses, undo and export from the page all write `cut_plan.json`; the 540p browser copies took 11 minutes and 221 MB. Playback works in a real browser (seven changes of clip in a row); its sound has not been checked, and its phone-width layout only at 390 px in headless Chrome, not on a phone. What the page gained since 0.1.6 (keys, errors) was checked on small projects, not on this one again. A montage shot left out and kept again was checked on a real 150-second montage of 51 shots (each shot alone, 286 pairs, and 3750 random steps of leaving out, keeping and moving): the cut was as a model says it should be. A spoken line left out and kept again was checked on a real talking project (162 lines, 108 spoken, 4 dissolves; three chapters added to a copy for the check): each line alone, 138 pairs, 120 lines moved first, 79 with a third line moved meanwhile: where it was, with its chapter and dissolve. The page itself was not clicked for that |
| Talking-head takes and retakes: **Experimental** | 25 lines said twice in the Japan trip (no deliberate retakes) | a line repeated in one breath ("咖啡咖啡") ranks above the clean one in 5 of 25; untested on real retakes |
| A trip sorted into episodes and sections before cutting (`catalog`, [series](series.md)): **Experimental** | one island trip: 238 clips, 289 min | catalogued in under 10 minutes and sorted into 4 episodes by an AI client; three of them cut by their outlines. Tried on this one shoot only |
| A lively, variety-show style cut (zooms, reaction titles, title sounds): **Experimental** | cuts from the same trip | zoom keyframes and titles come into Final Cut Pro and Resolve and stay editable there; one 9½-minute cut made with it, not yet finished by hand in an editor |
| Final Cut Pro 13 | a 3-minute montage of a 139-clip island trip, a 10-minute talking cut, the sorted event (`organize`); a 60-second, 27-shot montage from import to export | imported with no warning seen; clips, dissolves, markers, keyframes and keywords match in the XML it exports again. Muted shots played their camera sound; they are now written at −96 dB, and the film exported from the 60-second montage has no camera sound under the song (measured, not listened to). Its picture matches SiftCut's preview, one frame of each shot compared. HDR clips from an iPhone (HLG) were blown out there; a cut with HDR is now written as FCPXML 1.11 and they look right (12 uses in a 9½-minute cut). Log colours not checked |
| Premiere Pro, CDL | | not yet imported into those (the Premiere XML and the OTIO do import into Resolve). A path with Chinese, spaces, `&`, `"`, `#`, `%`, `<>` or `'` is written so that every format reads it back (automated tests; no such path was tried on real footage or imported) |
| Markers (why each piece is there) | the Japan montage, Resolve 21 | not read from FCPXML; the import script (Mac) or `timeline-markers.edl` brings all of them, in their colours, with notes |

Speech: English and Mandarin (other whisper languages untested). macOS is the main platform.

The imports in the table were made as each part was built, before 0.1.1; 0.1.1 and the builds after it have not been
imported into an editor.

Messages in Chinese (`--lang zh`, on the commands whose `--help` lists it): the text after a warning's or a gap's label
is still English, the Chinese beside Resolve's and Final Cut Pro's menu names was not compared with their Chinese interfaces, and no native
reader has read it through.

**Linux:** the test suite passes there on every change (GitHub's Ubuntu runner, x64, Node 20, with only ffmpeg
installed), but with seven tests skipped: the five transcription tests and the one test of the real tagging model,
because whisper.cpp and that model are not on the runner, and the check of the FCPXML files against Apple's DTD, which
is not there either. So scanning, planning, montage and export are exercised on Linux by
the tests; **speech transcription, the real tagging model and a whole cut of real footage have not been run on Linux.**
On the Mac the tests are run on Node 22. Not tried at all: the three install lines on a clean Mac, from nothing; Linux on
ARM; the tests on Linux with a Node other than 20; Windows.

## Tests

1226 pass and 1 is skipped on generated footage (commit 3c46f24, macOS, Node 22, four shards run one after another).
What is still wrong and known: a stretch left out while another stretch of its clip plays is missing from the rejects
timeline; a field inside a cut plan's `params` that SiftCut does not know is dropped at the first edit.

## Speed

On the Japan trip above (200 clips, 84 minutes) on the test Mac, `scan` took 23.5 minutes and Mandarin
`transcribe` 16 minutes. On an Apple M5 Pro, 50 4K clips (7.25 GB, 16.5 minutes) went from `scan` to `export` in
5 minutes 42 seconds. Since then SiftCut decodes on the Mac's media engine, with the same measurements and the same
preview frames: on six 4K clips `scan` went from 54 to 15 seconds, and an 8-shot `export` from 37 to 24. The whole
trips were not timed again, and nothing on other machines yet.
