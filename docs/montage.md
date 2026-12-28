# A montage cut to music, step by step

One command does all of it:

```sh
siftcut go ~/Footage/trip --music ~/Music/song.mp3 --length 60 --aspect 9:16   # --lang zh for Chinese
```

It runs the steps on this page in order: scan, tag, music, montage, colour (detect, then balance), export. It reuses the scan, the
tags and the camera profiles, and keeps an existing `cut_plan.json`, as it may hold your edits;
`siftcut montage ~/Footage/trip --force` cuts again (the old cut is backed up first). Each step is also a command of
its own. What has been tried on real footage: [tested.md](tested.md). The sizes of the models: the
[README's table](../README.md#models-files-and-privacy).

## 1. Scan

`siftcut scan ~/Footage/trip` (add `--fix-vfr` for phone footage, `-r` to include subfolders): the same scan as for a
talking video, see the [README](../README.md#2-scan).

## 2. What each shot shows: `tag` and `find`

```sh
siftcut tag ~/Footage/trip                # --lang zh for Chinese
```

A small image model (CLIP) runs on your computer and tags every scene frame: landscape,
street, food, people, performance… It also marks stretches that look unusable: the camera carried or set down, out of
focus, too dark. Each frame also gets a shot size (wide, medium, close-up). Marked only, nothing is removed; the AI director gets them
as hints. On real travel footage most of these marks were wrong, so the montage only prefers other shots to them, never
holds them back.

A second model looks at which way up each frame is: a camera worn on the body or hung somewhere
keeps the rotation it had when recording began, so half a clip can be upside down. The montage holds such stretches back
as it does nearly black ones: used only when nothing else fits. Only three such frames in a row are marked, and a frame that is clearly
under water is never counted; it can still be wrong under water, straight down, in the dark and on pictures of pictures. SiftCut does not turn them; do that in your editor. Tagging takes longer with it: about 0.2 s
a frame on an M-series Mac.

Then `siftcut find ~/Footage/trip "dancers in costume"` finds shots by what they show
(English, or a tag name such as 美食).

## 3. The song: `music`

```sh
siftcut music ~/Footage/trip ~/Music/song.mp3      # --lang zh for Chinese; a long video: several songs, in order
```

Finds the tempo, every beat and how loud each beat is (the build-up and the drop), on your computer, with the Beat This!
beat model. Only these numbers are saved; the song is not copied.

## 4. The cut: `montage`

```sh
siftcut montage ~/Footage/trip --length 60 --aspect 9:16   # after tag and music; defaults: all the songs' length, the brief's aspect or 16:9
```

Cuts usable shots on the song's beats in the order of the trip: the shoot falls into moments (another place or time of
day wherever the recording pauses 20 minutes or more), and the cut shows a few of them properly, about four shots
each, spread over the trip (a busy hour does not take over). Each moment opens on its widest shot, the rest follow in
recording order, a clip once and no look-alikes while there are others. Every shot lasts at least 2 s (down to 0.8 s when the pacing is taken from a film of yours with `--like`); longer where
the song is quiet (for this song), quicker in a short cut. `--pace relaxed` holds the shots about twice as long
(3.5 to 8 s), `--pace tight` about half (from 1.1 s), `standard` is the default; the cuts stay on the beats. Shots are
chosen by the same rules, but a tighter cut needs more of them, so with little footage it comes out shorter. `--pace`
and `--like` do not go together. The
result is `cut_plan.json`, exported as usual: the timelines carry the song on their audio track from the start (the
clips' own sound is left off), and `preview.mp4` plays it. A cut no longer than the first song (`--length 60`) uses that song's
loudest stretch, the chorus or the drop, not its intro.

Cuts are hard cuts on the beat, with a
short dissolve where the place or time changes (20+ minutes apart; in a cut with chapters only where one begins) and
in the song's quiet passages, when both shots have the footage for it. First version, by
rules.

### A long video, several songs, chapters

A longer cut (say a 10-minute vlog with `--length 600`) plays
the songs back to back, dissolving where the next one begins, with a chapter marker where the shoot moves on to
another day, place or time of day: only where everything before was recorded earlier and everything after later, and
only chapters of at least 30 seconds of the cut. In such a cut a change of place gets its dissolve only where a chapter
begins.

### Vertical and square cuts

A vertical (or square) cut of landscape footage moves the frame
on each shot to its main subject (a person, an animal, a dish), looked for on up to three of its thumbnails by a small local
detector (DETR), or else to the part that best shows what the shot is of. Where a crop would cut
the subject or someone else in two (a close-up wider than the frame, someone walking across it, people at its edge),
the whole shot is kept instead: over a blurred copy of itself in `preview.mp4`, with bars in the timeline. The moved frame is
written into `preview.mp4` and the FCPXML; the Premiere XML and the OTIO only say it in the shot's reason.

## 5. Colour and export

`go --music` then finds each clip's camera profile (unless a `color.json` is there), balances the shots' colour and
exports. Add `--look <id>` to put a colour look on every clip (`siftcut color looks` lists them). On their own: `siftcut color detect`, then `siftcut color balance`, which stops without the `color.json`
that `detect` writes ([colour](color.md)); then `siftcut export` ([export](export.md)).

## A whole trip, several films

```sh
siftcut catalog ~/Footage/trip -l en
```

Minutes for hundreds of clips: pictures and first words of everything. Your AI client then sorts it into episodes with sections, and each episode's cut is held to its outline, one subject after the other. **Experimental**: tried on one shoot. See [`series.md`](series.md).

## Limits

- A montage is never longer than its footage can fill without showing a shot twice: asked for more, it is cut shorter and says so (33 clips, 18 minutes of footage, asked for 10 minutes: 2 minutes 33 seconds). A long, steady scene can show two different stretches. Very shaky seconds are cut off, but what a shot shows is not judged: look through the cut and swap what doesn't belong.
- Some cameras mark a clip as turned when it is not, and every player and editor then shows it on its side. SiftCut knows this of the DJI Osmo Nano (8 marked clips on one trip: 6 upright pictures laid over, 2 looking straight down): a montage uses such clips only where nothing else fits and names them, and the AI director is told. Nothing is turned back for you: in your editor, rotate the clip. The tagging model (CLIP) cannot see which way is up (tried: it picked the right way for 16 of 109 frames); the second model that looks at this ([which way up](#2-what-each-shot-shows-tag-and-find)) only holds stretches back, and can be wrong.
- Shot tags only steer the choice ([what was tried](tested.md)); check the cut.
