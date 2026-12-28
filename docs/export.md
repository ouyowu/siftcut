# Export: DaVinci Resolve / Final Cut / Premiere timelines and a preview

```bash
siftcut scan       <footage folder>            # add --fix-vfr if any footage has a variable frame rate
siftcut transcribe <footage folder>
siftcut brief      <footage folder>
siftcut plan       <footage folder>
siftcut export     <footage folder>
```

`export` reads the `cut_plan.json` next to `manifest.json` and writes the result to `export/` in the working folder (exporting again overwrites it):

| File | What it is for |
|---|---|
| `preview.mp4` | Watch the rough cut straight away. **Low quality, not a final render** |
| `timeline.fcpxml` | FCPXML 1.10, or 1.11 when the cut has HDR clips. **Use this first** to import into DaVinci Resolve; Final Cut Pro reads it too |
| `timeline.otio` | OpenTimelineIO. Use it only if the FCPXML import has problems |
| `timeline.xml` | Final Cut Pro 7 XML, **for Premiere Pro** (Premiere cannot read FCPXML or OTIO) |
| `timeline-markers.edl` / `rejects-markers.edl` | The timelines' markers (why each piece is there, with colours) for DaVinci Resolve, which reads none from FCPXML. See below |
| `rejects.fcpxml` / `.otio` / `.xml` | **Everything that was cut**, on a timeline of its own. See below |
| `subtitles.srt` | A talking cut's subtitles (see "Subtitles and titles"). Not written when the cut has no spoken line |
| `titles.json` | The director's titles, when there are any (see "Subtitles and titles") |
| `chapters.txt` | Chapter times and titles, when the cut has chapters (a long montage, an episode cut by its outline) |
| `decisions.md` | The edit log: for every clip and every sentence, whether it was kept or cut, why, and where it sits in the rough cut |
| `seams/` | Every cut of `preview.mp4` as pictures, one row per cut, ten cuts a sheet: frames 5 and 1 before the cut, then the cut and 4 after. `decisions.md` ("Seams") lists jump cuts and stretches used twice. Look for jumps in colour, exposure, framing or movement. With `--no-preview` there are no pictures, only `seams/seams.json` (where the cuts are) |
| `preflight.json` | The check before anything else is written: is every piece of the plan bound to a file, a valid range, a reason and a beat or pause? `pass`, `draft` (with its gaps) or `invalid`. See "Preflight" below |
| `verify-stills.jpg` | Only with `--verify-stills`: one sheet of stills from the preview's key places. See "Verify stills" below |
| `color-balance.ccc` / `.edl` | Only after `siftcut color balance`: the balance as ASC CDL for grading yourself (see [color.md](color.md)) |

Options: `--fps 29.97` (by default, the frame rate that covers the most running time in the cut), `--format fcpxml|otio|xml|all` (default `all`), `--no-preview`, `--verify-stills` (after the preview: check it and write `verify-stills.jpg`; skipped with `--no-preview`, and it says so), `--taiwan` (subtitles, titles and the chapter titles in `chapters.txt` in Traditional Chinese, Taiwan usage), `--lang zh` (the messages in Chinese), `--plan <file>` (exports another cut plan into `export/<file name>/` without overwriting the default export; `plan --check --plan <file>` checks it first).

After you change `cut_plan.json`, just run `export` again. Problems that would break the timeline (for example a cut inside a sentence, or a cut past the end of the clip) stop the export. Bookkeeping problems, such as a total duration that was not updated, only give a warning. To check first, use `plan --check`.

## Open in DaVinci Resolve

> **Imported into DaVinci Resolve** (Mac): on 2026-12-09 (free version) the FCPXML of a 5-minute talking cut with a teaser: every clip was found, the length matched, and the B-roll on V2, the teaser music with the quieter bed under the talking, the teaser's zoom keyframes and the dissolves came through. On 2026-12-13 (Resolve 21) a 10-minute talking cut with four songs under it (their fades in and out came through as volume keyframes), its rejects timeline, and a 90-second montage (every cut on its frame, the dissolve, the song, the end fade, 4K). **DaVinci Resolve (21.2.1, free) reads no markers from FCPXML** however they are written, and writes none into the FCPXML it exports; the 2026-12-09 project has none either. In the same test the montage's `timeline.otio` brought its markers in on the clips, with their colours, and `timeline.xml` as blue timeline markers, but 12 of its 14 25 fps clips came in offline from both. On 2026-12-14 (REPORT-RESOLVE-3) the marker EDL (below) brought every marker onto the FCPXML timeline, 38 of 38 and 164 of 164 on the rejects, in their colours and on their frames; the Premiere XML came in with every clip online; and after a fix of its source times the OTIO brought all 38 markers with their notes, the 25 fps clips within a frame of the FCPXML. A new project found none of the OTIO's clips until pointed at the footage folder; on 2026-12-15 (REPORT-RESOLVE-4), with files named by plain path as Resolve does, a new project found all 36 clips and the song, and the marker EDL's notes came into Resolve's Notes, 38 of 38. On 2026-12-25 (21.2.1) a 9½-minute talking cut with HDR clips, so FCPXML 1.11: all 55 pieces, 244 titles, 64 connected clips and sounds, the zooms and the levels and fades of its four songs in place, read back from Resolve's own export. Its iPhone HDR clips are not blown out there but looked yellowish and flat until they got the LUT (see "Colour" below); with it they match the preview. Not yet imported: the CDL. Other checks: the FCPXML is valid against Apple's official 1.10 DTD; the OTIO reads correctly with the official OpenTimelineIO library, and all clips and transitions stay within the source media. Menu names may differ between versions.

**On a Mac with DaVinci Resolve installed, it takes one click.** `export` puts a script into Resolve's Scripts menu. In Resolve, choose **Workspace → Scripts → SiftCut import \<folder\>-\<id\>** (the footage folder's name with an 8-character id after it, such as `trip-1a2b3c4d`; with the plan's name after it when the plan is not `cut_plan.json`). It makes a new project named after the footage folder, imports `timeline.fcpxml`, adds every marker with its colour and note, puts the LUTs on the clips that need one (see "Colour" below), opens the Edit page and saves. It works in the free version.

- **It first saves the project you have open.** Making a project closes the open one, and Resolve would drop its unsaved changes without asking. If that project never had a name, Resolve asks for one; cancel, and nothing is imported.
- An earlier import is never touched: the next one gets a "2" after its name.
- The script belongs to the last export of that plan. If the export is gone or its disk is not connected, nothing is imported, and a red marker on the open timeline says so.
- The rejects timeline is not included; import `rejects.fcpxml` by hand when you want it.
- `SIFTCUT_RESOLVE=off` in the environment keeps SiftCut out of Resolve's folders.

Tried in Resolve 21.2.1 (free) on 2026-12-25 with a 9½-minute cut: all clips and 161 of 161 markers, the LUT on all 12 uses of HDR clips and on no other, saved, in about 12 seconds; imported again, it made a second project and an unsaved change in the first was kept. Not tried: the App Store version of Resolve.

By hand (Windows, Linux, the rejects timeline, or a project you already have):

1. Create a new project. Set the timeline frame rate to match the export first (`export` shows it on its first line), because once the project has a timeline you may not be able to change the frame rate.
2. File → Import → Timeline, and pick `timeline.fcpxml`. If it says it cannot find the media, point it to the original footage folder.
3. Markers: in the Media Pool, right-click the new timeline → Timelines → Import → Timeline Markers from EDL, and pick `timeline-markers.edl` (`rejects-markers.edl` for the rejects timeline). Each marker is named after its reason, in its colour, with the clip or a longer explanation in its notes. The reasons are also in `decisions.md`.
4. Compare with `preview.mp4`: check the total duration, the cuts, sound and picture orientation, and the markers and fades.

Clips refer to the original files by absolute path and are not re-encoded. Footage processed with `--fix-vfr` refers to the proxy files. If you move the footage, run `scan` and then `export` again, or relink the media in Resolve.

## Open in Final Cut Pro

`timeline.fcpxml` is Final Cut Pro's own format (FCPXML 1.10; 1.11 when the cut has HDR clips): File → Import → XML…. Imported into Final Cut Pro 13.0.1 on 2026-12-17: a montage and a talking cut came in with no warning seen, and the XML Final Cut exports again has every clip, dissolve, marker, zoom and volume keyframe in its place. In that first import the camera sound of muted shots was on: Final Cut ignores the picture-only mark (`srcEnable`). Their volume is now written as −96 dB, which Final Cut kept when a seven-clip test file was imported and exported again; to use a shot's own sound, raise its volume. On 2026-12-23 a 60-second, 27-shot montage went from import to an exported 1080p film: no warning, no camera sound under the song (measured in the exported film, not listened to), and the picture as in SiftCut's preview, one frame of each shot compared. HDR clips (an iPhone's HLG) were blown out in Final Cut until 2026-12-25, because it converts no colour in a 1.10 file; as 1.11 the same clip looks normal, compared on one clip side by side. A 1.11 file also imports into Resolve 21 (see above). The file carries no LUTs, so check the colours of log footage.

To hand someone the whole footage folder sorted, `siftcut organize <folder>` (add `--lang zh` for Chinese keywords) writes `organize.fcpxml` into the work folder: every clip in one event, pointing at the original files (nothing copied or changed), with
- keywords, each over the stretch it applies to: what each scene shows and its shot size (from `siftcut tag`; only when more than half of the scene's usable frames agree), where someone speaks (from `siftcut transcribe`), the day it was shot (from the date in the file name, as DJI cameras and phones write it in local time, else from the file's creation time, which is UTC), and "very shaky" scenes; Final Cut makes a keyword collection of each;
- rejected ranges: stretches `tag` found unusable, nearly black stretches, and whole clips scan rejected, each with the reason as its note (in Final Cut, *Hide Rejected* hides them; nothing is deleted);
- favourite ranges: what `cut_plan.json` uses, if there is one (pieces that follow each other as one range). For another episode's favourites, save that plan as `cut_plan.json` first.

Run `scan` first, and `tag` and `transcribe` for those keywords. Imported into Final Cut Pro 13.0.1 (139 clips): every keyword, rejected and favourite range over the same stretch.

## Open in Premiere Pro

> **Not yet tested by actually importing into Premiere.** Checks done so far: the file was read back with OpenTimelineIO's FCP 7 XML adapter (a separate, independent implementation) and compared with the OTIO of the same timeline. Clips, lengths, referenced files and number of markers all match, and start times are within one frame.

1. File → Import, and pick `timeline.xml`. Premiere creates a new sequence with the same name. If it says it cannot find the media, point it to the original footage folder.
2. Compare with `preview.mp4`: check the total duration, the cuts, and sound and picture orientation.

How it differs from the Resolve version (all to avoid writing anything Premiere might read wrongly):
- **Cuts have no audio fades**; they are hard cuts. The cuts are already placed on pauses (see the pre-export check below). To add fades, select all clips and press Ctrl+Shift+D (Mac: Cmd+Shift+D) to apply the default audio transition.
- **Markers are on the sequence** (on the time ruler). The title is the reason, the comment is the clip and sentence number. **They have no colour**; the category is written in the title.
- Clips whose frame size differs from the sequence (for example horizontal footage in a vertical sequence) are not cropped automatically. After import, use "Set to Frame Size" or "Scale to Frame Size".
- Each clip gets at most two audio tracks (one for the left channel, one for the right), and picture and sound are linked.

## What was cut: the rejects timeline and the edit log

SiftCut never lets anything just disappear:
- **The `rejects` timeline**: sentences and whole clips that the cut plan dropped (retakes, accidental recordings, black frames, nothing but filler words, and so on), laid out in shooting order on a timeline of their own. Each piece has a `DROP · category: reason` marker. To bring a piece back, copy it from this timeline into the rough cut. Clips with no picture and files that cannot be found are not included; you get a warning instead.
- **Sorted by cause, with colours**: every dropped piece is tagged with a category. The category is worked out from the data (the takes of the same line that were not chosen, the scan results, filler-word detection), not guessed from the wording of the reason, so the AI director writing reasons in its own words does not affect it:

  | Category | When | Marker colour (OTIO) |
  |---|---|---|
  | Retake | Takes of the same line that were not chosen, NG takes, restart phrases such as "sorry / take two" and the unfinished line before them, shooting commands (the line removed by "cut that", and the command itself; see `shooting.md`) | red |
  | Filler | The whole sentence is only filler words such as um or uh | pink |
  | No speech | The whole clip has no usable voice | yellow |
  | Bad footage | Accidental recordings, black frames, blur, overexposure, underexposure | purple |
  | Editor's choice | Anything else, for example the AI director judging it off topic | blue |

  FCPXML and Premiere XML cannot set a marker's colour, so the category goes in the marker title: `DROP · Retake: reason`. In Resolve the OTIO colours came through (REPORT-RESOLVE-2); the marker EDL carries them too.
- **`decisions.md`**: near the top, after the counts of what was dropped and the cut check, come the places that need review ("To review", with their times in the rough cut), then one table per clip: source time, position in the rough cut, decision (`KEEP`, `REVIEW`, `DROP`), the sentence's text, and the reason. When a client asks "where did that line go?", look it up in this file.

Why not "disabled tracks" (putting the cut pieces on the same timeline and disabling them): how Resolve and Final Cut handle disabled clips when importing FCPXML has not been tested. A separate timeline only uses what the main timeline already uses.

## Pre-export check: does a cut clip a word?

Every export checks **every cut on the final timeline** (already rounded to whole frames) by measuring it against the original audio, not the transcript. It uses the same voice detection that placed the cuts during transcription:
- **Cuts into sound**: the cut lands right in speech, which most likely clips a word or a breath. `decisions.md` says "cuts into sound (a word or breath)".
- **Too little silence**: the cut is closer to the nearest speech than the fade at the cut (33–42 ms), so the fade eats into the edge of the word. `decisions.md` says "only … of silence, less than the … fade".

Only pieces with speech are checked. Cutting in sound is normal for B-roll, ambient sound and music, so those do not count. Pieces from clips with music or a crowd under the voice throughout are not judged either, because the check cannot tell speech from that background; `decisions.md` names those clips so you can listen to their cuts. The results go in the "Cut check" section of `decisions.md`: how many cuts there are, the smallest and median margin, and **the rough-cut times of the cuts with problems**. Listen to those first. It does not move any cut and does not stop the export. The one thing it changes is the fade of a piece cut in sound, which is made longer (see "Sound at the cuts").

## Delivery check: on the beat, and how loud

After the preview, the "Delivery check" section of `decisions.md` measures the cut as it was laid out and rendered:
- **Cuts on the beat**: every cut of a montage, and of a talking cut's teaser, against the nearest beat of the song where the timeline plays it. Each cut and the song's start are rounded to whole frames, so up to a frame (33 ms at 30 fps) is normal; cuts further off are listed with their place in the cut, and the export warns.
- **Loudness**: the preview's integrated loudness (EBU R128), loudness range and true peak. Over −1 dBTP the export warns: it may clip. The preview's sound is AAC, so these are close to, not exactly, what your editor will measure. Streaming sites turn films louder than about −14 LUFS down; YouTube does not turn quieter ones up. Set the final level in your editor.

## Preflight: is every piece bound? (exit codes 0 / 2 / 1)

Before any timeline is written, `export` checks that every piece the plan keeps is bound to something real, and answers in three ways. The answer is the command's exit code, so a script or an AI client can act on it, and it is written to `preflight.json` (with every finding as `code`, `at`, `message`) and summed up under "Preflight" in `decisions.md`:

| Exit code | Status | Meaning |
|---|---|---|
| `0` | `pass` | Every piece is bound: its file is there, its range is inside the clip, it has a reason, and its cut lands where the plan's rules put it (a sentence's end or a measured pause; a beat, for a montage or a teaser) |
| `2` | `draft` | The timelines **are written**, but gaps are still open, each one listed. Nothing is made up to close them |
| `1` | `invalid` | The plan cannot be laid out. Only `preflight.json` is written |

What makes a plan **invalid**: it cannot be read; a cut inside a sentence or past the end of a clip; a clip, sentence or section the footage or the episode's outline does not have (see [series.md](series.md)); a footage file, song or title sound that is no longer there; a piece whose list of sentences does not match what it plays; a pause you marked to keep that the cut no longer keeps; words cut out of a line that the line no longer says there; nothing kept.

What makes it a **draft**: a sentence or clip that is neither kept nor dropped, a total that was not updated, a line's other takes missing, a sentence played only up to a pause inside it, a piece both kept and dropped; a reason that only holds the place of one (`TODO`, `?`, `待补`); a song without beats in `music.json`, or a cut more than 60 ms from its beat; a montage SiftCut cut more than a tenth (and more than 5 s) shorter than asked for, because the footage shown once fills no more. Segments marked for review are counted (`toReview`) but are not gaps.

`siftcut check <footage folder>` runs the same check without writing timelines (`--plan <file>` for another plan); it does write `export/preflight.json`, and `verify-stills.jpg` when a `preview.mp4` is there. Where there is no manifest or no `cut_plan.json` (a mistyped folder name, a folder never scanned), `check` and `export` say so and write nothing. `siftcut plan --check`, `siftcut montage` and `siftcut go --music` end with the same exit code for the plan they checked or wrote.

## Self-check: same shot size, long holds, beats and reuse

The "Self-check" section of `decisions.md` counts three things on the laid-out timeline that a viewer feels and a plan does not show. **It only says so**: nothing is changed, and what you or the AI director decided stands.

1. **The same shot size three or more times running** (wide / medium / close, from the AI director's shot tags, else from `siftcut tag`), and **three or more dissolves running**. Pieces with a spoken line are left out: a talking spine stays on one framing. Without tags it says "not checked", not "none".
2. **A picture without a spoken line held over 4 seconds**, on the main track or as B-roll, with its place and length.
3. **Beats and reuse**: how many cuts are meant for the beat, the median and largest distance from it, how many are further than a frame (the "Delivery check" lists them), and the cuts into a stretch of a clip the cut has already shown (the "Seams" section lists them).

## Verify stills: a last look by machine

`siftcut export --verify-stills` checks `preview.mp4` after rendering it, and `siftcut check <footage folder>` does the same for a preview exported earlier:

- **Decoding**: every video frame is decoded; anything the decoder complains about is printed.
- **Frames**: the number of frames against the timeline's (with `check`, only the file's count).
- **Loudness**: integrated loudness and true peak, as in the delivery check.
- **`verify-stills.jpg`**: one sheet, four frames to a row: the first frame; the last frame before and the first after each of the first four cuts; the middle of the longest piece; the end, just before the fade to black. ffmpeg here has no text drawing, so the order is listed in `decisions.md` ("Verify stills") instead of on the picture.

A check that fails here is a warning (`[verify] preview.mp4 did not check out …`): it does not change the exit code, which stays as the preflight set it. A script that needs to know has to read the warnings.

**Stills picked by a machine do not replace watching and listening to the whole cut.** They show that it rendered and where to start looking, not that it plays well.

## B-roll, by framing

When the AI director has tagged the shots (see `mcp.md`), `decisions.md` also lists every shot that is not mostly someone talking, wide shots first: the clip, its time in the clip, **its place in the rough cut or "not used"**, and what it shows. Use it to pick cutaways in your editor. A shot is left out when, from the first spoken word in it to the last, someone talks through more than half of it; a line said in passing does not count.

Cutaways the director chose (`cut_plan.cutaways`) are placed on a **second video track** from where the line they cover begins to be spoken, or from the moment in it the plan names (`over.at`), picture only, so the line's sound goes on underneath (FCPXML: a connected clip on lane 1; Premiere XML: video track 2; OTIO: track V2). Each one ends where the next begins. Its blue marker (`B-roll: …`) is on the main track, on the piece that holds the line, not on the B-roll clip. One that begins or ends less than half a second from a cut is lengthened to it, as far as its file goes, so the speaker does not flash up for a few frames beside it. Move, trim or delete them like any clip.

A teaser at the start (the director's `teaser` ranges) is laid out as shots without their own sound, with the first song of `music.json` underneath on its own audio track; each teaser cut sits on a beat. Each teaser shot slowly pushes in or pulls out (scale 1.03 ↔ 1.13), in turn, and the shots dissolve into each other and into the first line (at most 0.5 s). FCPXML keyframes the scale (`adjust-transform`; Resolve keeps the keyframes); Premiere XML and OTIO only say it in the marker, so add the movement there by hand; the preview shows it. Dissolves are in all three.

The threshold (the fade length) has not yet been calibrated on real footage. Research suggested leaving 120–250 ms; the rules-based plan currently leaves 80–150 ms. Whether to widen it will be decided once there are check results from real footage.

## Subtitles and titles

A talking cut also writes `subtitles.srt`: every kept line, in timeline time, from the transcript (or the director's corrected text), broken into short lines (16 Chinese characters wide, a Latin letter or digit counting half, without the comma or full stop at a line's end; 42 characters for English), each shown while its own words are said (from the timed words of the transcript; Chinese lines break where the speaker's phrases end, or at the spaces of a corrected text). A line told twice, in the opening and again later, is subtitled both times. Import it into Resolve's subtitle track and set the look once there. Chinese breaks at punctuation first, then only between words, as ICU's word dictionary (the one in Node) finds them, so names and numbers stay whole; the dictionary can still be wrong about an unusual word. The text stays as transcribed (simplified, for Mandarin); `siftcut export --taiwan` turns subtitles and titles (and the titles' file names) into Traditional Chinese with Taiwan's words (视频 → 影片, 出租车 → 計程車), by OpenCC's dictionaries (opencc-js); words it would swap for a different word where the speaker meant their own are kept as said (`KEEP_WORDS` in `titles.ts`: 性能, 性价比). Check names it does not know.

Place cards and emphasis words (the director's `titles`) are not drawn by SiftCut (its ffmpeg has no text rendering, and a look belongs to you). Export writes `titles.json`: the timeline's size and frame rate, and for each title its kind, text, start, length (place cards 3 s, emphasis words 2 s; a word starts where the line says it, estimated from its place in the line's text) and file name, such as `titles/place-Osaka.mov`. Render each as a clip with alpha (ProRes 4444) under that name in the work folder, in any tool, and export again: SiftCut puts every one it finds on a third video track (FCPXML: lane 2 above the B-roll; Premiere XML: video track 3; OTIO: V3) and into the preview, cut short where the next one starts. The others are listed in a warning. Whether Resolve reads the alpha of an imported ProRes 4444 by itself has not been checked; if the title covers the picture, set its clip attributes' alpha mode. Tools that render HTML or React to video with an alpha channel (HyperFrames, Remotion) can make these clips; neither has been tried with SiftCut.

**Titles you can retype.** Titles without a rendered file are written into `timeline.fcpxml` as Final Cut Pro's own Basic Title: the editor draws them, so their words, font and place can be changed there. They spring up, in yellow, pink, orange or green with a black outline. `captionStyle.font` in the plan names an installed font (default PingFang SC), and `captionStyle.subtitles: true` puts every subtitle on the timeline the same way, the words in a line's `highlight` larger and in yellow. Neither the preview nor `timeline.xml` and `timeline.otio` have these titles.

**A lively cut (Experimental).** For a variety-show style vlog the plan can also hold `zooms` (the picture pushed in on a moment and back out: scale keyframes in the FCPXML, rendered in the preview, only named in the plan for the other two formats), `titles` of the kind `reaction` (a short comment, 4 s, on a line or on a moment of a shot: `over: { clipId, at }`), and `titleSounds` (your own sound files as each kind of title appears; FCPXML and preview). The AI director writes them when you ask for that style.

## Markers

Every kept piece gets a marker:
- **Title**: `Keep (0.90): reason`; pieces that need review get `REVIEW (0.40): reason`. The number in brackets is the confidence. It is a fixed value, not a probability, and has not been calibrated.
- **Note**: clip name, sentence number, and the other takes that could replace it (clip, time, score).
- Markers that need review are "to-do" markers in FCPXML and red in OTIO; all others are green. FCPXML cannot set marker colours, so look for `REVIEW` at the start of the title.
- Two more kinds sit on the kept pieces: a yellow `Chapter N · title` on the first shot of each chapter, and a blue `B-roll: …` on the line a cutaway covers.
- In DaVinci Resolve the colours come with the marker EDL, or with the import script on a Mac, which adds the markers itself and needs no EDL.

## Sound at the cuts

Every cut has a fade in and out to avoid pops: 1 frame on timelines at 30 fps or lower, 2 frames at higher frame rates, roughly 33–42 ms. In a rules-based cut plan, cuts are usually at least 80 ms from speech; when a sentence sits very close to the next one, the margin is smaller. Pieces that join end to end are merged into one, with no cut and no fade between them. A cut that the pre-export check finds in sound (a word or breath cut) gets a longer fade instead: 0.12 s, at most a quarter of its piece, so the sound does not stop dead.

**Jump cuts are punched in.** Where a speech piece follows another piece of the same clip (a pause or a sentence taken out, the speaker in the same place), every second piece of such a run is scaled up 12 %, so the cut reads as a change of shot rather than a jump. Not where B-roll covers the cut, nor on teaser shots that already move or after a dissolve. Written in FCPXML (a transform scale of 1.12) and the preview; Premiere XML and OTIO do not carry it yet: scale those pieces in your editor if you want it.

- `preview.mp4`: the fades are baked into the sound.
- FCPXML: written as volume fades.
- OTIO: no fades. Short audio cross dissolves of the same length are used instead. They cannot be added where the clips on either side have no spare media, nor at the start and end of the timeline.

If there are no fades after import, select all the cuts in Resolve and add very short audio cross dissolves in one go.

## Sound levels and music

- **A shot kept for its own sound** (`ambient` in the plan: no line, but the place is heard) plays that sound low, about 10 LU under the music (−27 LUFS, peaks under −12 dBTP), and is only ever turned down, never up. FCPXML writes it with the role "effects", Premiere XML as Audio Levels; OTIO has no volume, so there the shot is silent, and `export` says how many such shots there are.
- **Speech is brought to about −16 LUFS**, clip by clip: each clip gets one gain, measured (EBU R128, ffmpeg's `ebur128`) over the stretch the cut speaks from, at most ±12 dB and never above −1 dBTP, or −2 dBTP when the cut has music, whose peaks add to the speech's (a clip already near −16 LUFS that peaks higher is turned down; loud music or the preview's AAC can still raise the peak, which the delivery check measures). FCPXML writes it as the clip's volume, Premiere XML as its Audio Levels; OTIO has no volume, so there it is not set. The preview plays it.
- **Noise is not removed.** For shop music or a crowd under the voice, use Voice Isolation in Resolve (Fairlight / the clip's Inspector) or Premiere's Enhance Speech.
- **Music**: with `music.json`, the song plays under the teaser at −17 LUFS (measured the same way, about as loud as the speech; a song as mastered is often 8 dB louder), then 15 dB lower under the rest of the cut, starting again from the top when it ends. A song is played only as far as it is still heard (to a beat after its last beat above 15 % of its own loudness range), not into a long fade-out and the silence after it, and at each change of song, or where it starts inside a song or stops before its end, it fades in and out over 1 s; no song plays for less than 15 s (the one before it ends earlier instead) (FCPXML: the clip's volume, the fades as volume keyframes; Premiere XML: Audio Levels; OTIO: noted in the clip's metadata only). Shots marked `muted` have no sound of their own, so the song is all you hear there; where nobody is heard for 20 seconds or more it comes up to −17 LUFS, over 1.5 s, and goes down again before the next line (keyframes in the FCPXML; in the Premiere XML the song is cut there, one piece per level, without the ramp). A cut saved before 2026-12-26 keeps its low bed until the director saves it again.
- The cut ends on a one-second fade to black, picture and sound: baked into the preview; in the FCPXML a Cross Dissolve after the last shot and the last song's volume falling to silence. Premiere XML and OTIO end on a hard cut: add a fade in your editor.

## Colour: the LUTs in DaVinci Resolve

In `preview.mp4`, Log, HLG and HDR10 footage automatically gets a LUT that converts it back to normal. If you chose a look (`siftcut go <folder> --look <id>`, or `siftcut color detect <folder> --look <id>`), it goes on every clip after the conversion; without one it only converts. Footage whose Log profile cannot be identified, or that needs a manufacturer's official LUT that is missing, is left as it is, with a warning. Timeline files cannot attach LUTs, so without the next step such clips look washed out or, for HLG, yellowish in Resolve.

**On a Mac with DaVinci Resolve installed, `export` prepares this for you.** When a clip needs a LUT, it puts the preview's LUTs into Resolve's own LUT folder (`/Library/Application Support/Blackmagic Design/DaVinci Resolve/LUT/SiftCut/<folder>-<id>/`). The import script (see "Open in DaVinci Resolve") puts them on node 1 of every clip that needs one. For a timeline you imported by hand there is a second script: open the timeline, then choose **Workspace → Scripts → SiftCut LUT \<folder\>-\<id\>**; Resolve opens the Color page when it is done.

- A clip whose node 1 already has a LUT of your own is left alone. Running the script again does no harm.
- When nothing could be put on, a red marker at the start of the timeline says why. With Resolve's colour management on it stops, as it would convert the clips twice; its automatic setting showed the iPhone HLG clip it was tried on overexposed.
- After `siftcut color balance` the LUTs include each shot's balance, as the preview does: do not add `color-balance.ccc` / `.edl` on top.
- Do not delete the LUT folder while a project uses it. When you no longer need them, the folder and the scripts can go.

Tried in Resolve 21.2.1 (free, Mac) on 2026-12-25: all 12 uses of the 9 HLG clips of a 9½-minute cut, and no other clip. Not tried: log footage, a balanced montage, the App Store version of Resolve. On Windows and Linux, do it by hand:

1. Make conversion-only LUTs:
   ```bash
   siftcut color detect <footage folder> --look none
   siftcut color apply  <footage folder>
   ```
   `apply` lists which clips each LUT is for. The LUTs are in `color/luts/` in the working folder. **Pick the ones with `none` in the file name** (for example `hlg_legal_none.cube`). If you only have normal Rec.709 footage and no LUT was made, there is nothing to apply.
2. In Resolve: Project Settings → Color Management. **Set Color science to DaVinci YRGB and do not turn on automatic color management**, or HLG gets converted twice.
3. On the same page, click "Open LUT Folder", copy the `.cube` files in, then click "Update Lists".
4. On the Color page, select the clips that `apply` listed under this LUT, right-click → LUTs, and pick it.
5. Look at the converted result first. To add a look, grade it on a later node.

Once applied, colour and brightness should look about the same as `preview.mp4`. If it looks clearly washed out, the LUT was most likely not applied. If contrast and saturation are too high, it was most likely converted twice.

## Frame rate, aspect ratio and timecode

- **No speed changes**: when a clip's frame rate differs from the timeline's, the FCPXML states that no speed change is applied. Mixed frame rates have not yet been tested in Resolve.
- **Variable frame rate**: without proxy files the cuts may be off, and you get a warning. Run `scan --fix-vfr` first, then run `transcribe` and `plan` again, then export.
- **Aspect ratio** comes from the preset. When horizontal footage goes on a vertical or square timeline, it is scaled up to fill the frame and cropped from the centre. In all other cases the whole picture is shown, possibly with black bars around it. Resolution is set from the short side of the size most of the cut's running time is shot in, as displayed.
- **Timecode**: when a clip has timecode (drop-frame included), timing starts from it.
- Phone footage stored vertically with a rotation flag is handled in the orientation it is actually shown in.
- When a clip has several audio tracks, the preview only uses the first one (so iPhone spatial audio, for example, is not used).

## For developers

The golden files are in `packages/core/test/golden/export/`: one talking-head project at several frame rates and aspect ratios, and one montage (two songs, dissolves, moved shots in a vertical frame, chapter markers). After changing the export code:

1. Update them with `npx vitest run packages/core/test/export.test.ts -u` and **review every diff**. Do not just accept them.
2. Check them with `scripts/reference/check_exports.py` (Apple's DTD and the official OTIO library; usage is at the top of the script). The DTD is Apple's file and is not in the repository; Final Cut Pro includes it, and public copies exist (for example in CommandPost's repository). With `SIFTCUT_FCPXML_DTD=<path to DTD>` set, the tests check against it too.

Reference: auto-editor's `fcp11.nim` (public domain) was used as a reference for how to refer to media and use source timecode; none of its code is used. It exports FCPXML 1.11 by default and has no audio fades.

## Montage

A montage (`siftcut montage`) exports the same files with two differences: the song is on the audio track from the start of the timeline, starting at the point in the song the montage chose (for a cut shorter than the song, its loudest stretch) (FCPXML: a connected clip below the first shot, role "music"; Premiere: one track per channel; OTIO: the audio track), and the clips' own sound is left off. The song is brought to −17 LUFS over the stretch played, like the music under a talking cut (as mastered it is often 6–8 dB louder and can clip), and fades in over a moment where it starts inside the song. Each cut is rounded to frames from the running total, so every cut stays within half a frame of its beat however many there are. The song is referenced where it is, never copied. `preview.mp4` plays the song, faded out over the last second.

A vertical or square montage of landscape footage keeps a different part of each shot: `frameX` in the plan, the centre of the kept part. The preview crops there; FCPXML moves the filled clip with `adjust-transform` (positions are a percentage of the frame height); Premiere XML and OTIO keep the middle and say where in the shot's marker title (it is part of the shot's reason), because how Premiere reads a moved clip from XML is not documented reliably. A shot marked `fit: "blur"` (any crop would cut its subject or someone in two) is not cropped: the preview shows the whole frame over a blurred, enlarged copy of itself; the timelines place it whole (fitted, with bars), and its marker title says so, so you can add the blurred background in your editor.

Several songs (a long montage) follow each other on the audio track, each at its place (FCPXML: connected below the shot playing when it starts). Chapters, where the recording time jumps 20 minutes or more, are yellow markers on their first shots and a list at the top of `decisions.md`, titled with the local recording time from the file name where it holds one (DJI cameras and phones), else the file's creation time, which is UTC.

Dissolves: a montage cuts hard on the beat, but dissolves where the recording time jumps 20 minutes or more (a new place or time of day) and in the song's quiet passages; as long as one beat, at most 0.5 s and a third of either shot, centred on the cut, and only where both files have the footage for it. FCPXML writes Final Cut's Cross Dissolve, Premiere XML a Cross Dissolve transition item, OTIO an SMPTE dissolve; the preview blends them.

In DaVinci Resolve 21 the song, its level and the fades import (2026-12-13), and into Final Cut Pro 13.0.1 (2026-12-17, read back from its XML; 2026-12-23, measured in an exported film; not listened to). Premiere Pro is not tested yet; all three files pass Apple's DTD or the OTIO library's checks.
