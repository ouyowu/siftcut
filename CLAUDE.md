# SiftCut — notes for Claude

Local-first AI rough-cut assistant. Footage folder → `manifest.json` → `cut_plan.json` → an editable timeline
(FCPXML 1.10, FCP 7 XML, OTIO) for DaVinci Resolve, Premiere Pro and Final Cut Pro. Not a multitrack editor.

**Direction: travel / daily / lifestyle vlogs.** Hundreds of clips → pick the best moments → montage, long or short.
Work goes into the picture: per-moment quality, local content tagging + the AI director, music beats, transitions,
colour matching. Chinese and English. Two structures: a speech spine (talking or voiceover) + B-roll, built on the
talking-head code, and the music montage. The talking-head features (takes, restarts, shooting commands, possible
repeats, cut check) are kept and tested but not developed further.

## Generated files
All generated data goes where `SIFTCUT_HOME` says (`core/src/paths.ts`): set, models are in `$SIFTCUT_HOME/models` and
each footage folder's analysis in `$SIFTCUT_HOME/projects/<folder name>-<id>/`, nothing written into the footage
folder; unset, `~/.cache/siftcut/models` and `<footage folder>/.siftcut/`. New code writes only there. Originals are
read-only. Mature Python tools (colour-science, librosa, PySceneDetect, …) are not product dependencies: they make
reference data in `scripts/reference/` (dev only), committed to `packages/core/test/data/`, so tests need no Python.

## Commands
- `pnpm install`
- `pnpm test` — vitest; global setup builds fixtures automatically (~3s)
- `pnpm typecheck`
- `pnpm siftcut <cmd>` — run the CLI from source (tsx)
- `pnpm fixtures [--force]` — rebuild `fixtures/generated/` (git-ignored)
- `pnpm fixtures:voice` — regenerate the committed voice sample (`fixtures/voice/`)
- `pnpm build:npm` — the installable package in `dist/npm/` (`scripts/build-npm.ts`: esbuild bundles CLI + core into
  `siftcut.mjs`, plus `review-page.html`, the only file read at run time; add any new one there). Not published yet.

## Layout
- `packages/core` — the engine. **A pure library**: no `console.*`, no `process.argv`, no `process.exit`.
  Options come in as objects; progress goes out via `ProgressHandler` events (`src/events.ts`).
  The same core will back the CLI, an MCP server, and a desktop app.
- `packages/cli` — thin commander shell over core. Only place that prints.
- `core/src/scan.ts` orchestrates `media/{discover,probe,analyze,levels,vision,proxy,creation-time}.ts` → `manifest/schema.ts`.
  One ffmpeg decode per clip: the 16 kHz WAV, plus a 2 fps downscaled video chain (blurdetect, signalstats, scdet,
  blackdetect, metadata=print) that also writes thumbnails, and a 30 fps 128² grey branch for camera shake (`shake.ts`:
  global pyramidal Lucas–Kanade, high-passed, % of the frame's width per 1/30 s; > 0.35 very shaky; `measures.video.shake` per
  second, `scenes[].shake`; against OpenCV's feature tracking (`scripts/shake-compare.ts`, on real footage) camera moves agree, the jitter part reads 2–4× lower and correlates poorly; OpenCV also follows passing cars. Which is right is open: 15 fps had agreed better than 30 fps). Silence comes from the WAV with a per-clip threshold
  (noise floor + margin, `levels.ts`); scenes, representative frames and the contact sheet from the thumbnails
  (`vision.ts`). Unchanged files are reused from the previous manifest;
  after a new `ANALYSIS_VERSION`, their transcript links still are (REPORT-3 §2.1).
- `tools.ts` `hardwareDecode`: every decode of footage (scan, `--fix-vfr`, `rhythm`, review copies, the preview's pieces) goes through the Mac's media engine (2026-12-25: six real 4K clips, scan 54 → 15 s with the same manifest, export 37 → 24 s with the same frames; ProRes differs by ≤ 4 of 1023). A new ffmpeg call that reads footage puts it before `-i`.
- `core/src/transcribe/` — whisper words → `restoreRepeats` (`repeats.ts`: hears the part after a mid-sentence pause on
  its own, to find attempts whisper merged) → `buildTranscript` (sentences, pauses, cut points, NG). Raise
  `TRANSCRIPT_REVISION` when any of this changes, so cached transcripts are made again (whisper itself only below
  `WORDS_REVISION`). `voice.ts` (2026-12-26): Silero VAD v6.3 (MIT, 2 MB, pinned commit + SHA-256) says for every 32 ms whether a
  voice is heard. A line with < 0.2 s of voice within 0.5 s of it goes to `transcript.unheard`; a clip without a voice never reaches whisper
  (63 snorkelling clips: 48 of 80 lines, all invented; none of 139 lines of two talking-head shoots). `wordsAtVoice` moves the ends of whisper's
  phrases (`UNSPACED_LANGUAGES` only) to the voice when they are ≥ 0.5 s off: whisper starts a phrase where the last one ended, however long
  nobody spoke ("我们来看一下卫生间吧" 32–57 s, said at 55; 148 of 758 phrases of the guide, 447 s of dead air). Heard again by whisper: 25 of
  26 at the new place, only invented credits before it.
- `core/src/takes/` — `siftcut takes` ranks repeated takes of a line, within and across clips (`group.ts` → `score.ts` →
  `rank.ts`), into `takes.json`: best plus `alternatives`, each with scores and a reason. It drops nothing. For grouped
  lines, `plan` must use this ranking, not the transcript's `ng` (which always keeps the last take).
- `core/src/plan/` — `siftcut plan` turns transcripts, the take ranking and `edit_brief.json` into `cut_plan.json`
  (`build.ts`), cutting only between sentences and at the measured pauses inside them (`sentence.pauses`); a sentence
  with pauses becomes several segments that must follow each other. A pause is shortened only where that saves
  `MIN_PAUSE_CUT_SEC` (0.5 s): 59 cuts of 0.02–0.4 s inside shots read as stutter (a real-footage test). Nor where it leaves less than `MIN_PIECE_SEC` (1 s) of a shot between two cuts, if playing the pause whole adds ≤ `MAX_PAUSE_BACK_SEC` (1.5 s) and nobody marked it: 24 → 6 such flashes on three real cuts, 1 % longer. `speech.ts` turns sentences into these parts. Adjacent segments may touch (`a.end ===
  b.start`): that is one continuous piece, so export must not fade between them. `validate.ts` checks plans from the
  rules, the director or a human. `words.ts` (2026-12-25): words cut out of a line that stays, `cut_plan.cutWords`; transcript files never change, everything that works from a plan reads the lines through `withCutWords` (from `ctx.said`, so it can be asked again), as if there were a pause there of which nothing is kept (`pauses[].cut`, `padFrom` / `padTo`). Cut points (`cutPoint`): the quietest 50 ms within 0.35 s of whisper's phrase edge: words whole on both sides at 24 of 24 places of a Mandarin vlog, heard again by whisper; English word times (base.en) 5 of 30, so only `UNSPACED_LANGUAGES`, tried in Chinese only. A whole new plan loses them. `keepPauses` holds the human's marks and survives re-planning; a plan is never
  overwritten without `--force`, which makes a backup. `transcribe/restarts.ts` finds restart phrases ("sorry", "take
  two") and the unfinished line before them; `plan` drops both when `dropRetakes` is on. It also reads shooting commands
  said as a sentence of their own (`docs/shooting.md`): "cut" drops the line before, "keep" ranks that take
  first in `takes.json` (`mark`); exclamations ("ugh", "damn") count only after an unfinished line; commands never
  take part in take grouping (`takeCandidates`). Neighbouring kept lines that read alike (letters ≥ 0.7, below grouping) are both kept and
  marked for review as "maybe said twice" (`flagPossibleRepeats`): whisper mishears a repeat too much to group it. `plan --check` and `export` take
  `--plan <file>` for another plan.
- `core/src/export/` — `siftcut export` (see `docs/export.md`): `timeline.ts` lays the plan out on whole frames (the only
  place that does this maths), `fcpxml.ts`, `otio.ts` and `xmeml.ts` (FCP 7 XML for Premiere: hard cuts, sequence markers) only write it out, and `preview.ts` renders it with ffmpeg
  (audio is joined as PCM and encoded once; LUTs use look "none"; it ends on a 1 s fade, `END_FADE_SEC`, which the FCPXML also writes: a Cross Dissolve after the last piece, the last song's volume to −96 dB). The timeline's size is the one most of the cut is shot in (REPORT-RESOLVE: a 1080p first shot made a 4K montage 1080p). `loudness.ts`: each
  clip's speech to −16 LUFS (EBU R128 over the stretch the cut speaks from, ±12 dB, ≤ −1 dBTP, ≤ −2 where the cut has music: EP2's bed lifted a −1.0 line to −0.6) as `ExportMedia.gainDb`. Golden files: `core/test/golden/export/` (a talking-head project, and a montage). They only
  show change, so after updating them run `scripts/reference/check_exports.py` (Apple's DTD, OTIO library and its FCP 7 adapter). The DTD
  fixes the order of child elements. Source times start at the file's timecode, and sizes are as shown, after rotation.
  `review.ts`: nothing dropped is lost — the plan's `dropped` goes on its own `rejects.fcpxml/.otio` timeline (shooting
  order, "DROP · kind: reason" markers) and `decisions.md` lists every sentence's decision, reason and place in the cut.
  `dropClassifier` decides the kind (retake, filler, no speech, bad footage, editor's choice) from data — take groups,
  NG, restarts, scan flags, and `badFootage` on a drop (the director saw the picture; it outweighs NG) — never from the reason's wording; OTIO markers carry its colour, FCPXML only the label.
  Resolve 21 reads no FCPXML markers (REPORT-RESOLVE-2), so `markers-edl.ts` writes `timeline-markers.edl` / `rejects-markers.edl` beside an FCPXML export: one event per marker on its record frame, Resolve's own marker line `note |C:ResolveColor… |M:name |D:1` (the note before `|C:` goes into Notes), one marker per frame (Timelines → Import → Timeline Markers from EDL; REPORT-RESOLVE-3: 38/38 and 164/164 with colours and frames; REPORT-RESOLVE-4: notes into Notes, 38/38). OTIO `target_url` is a plain path as Resolve writes it (with file:// URLs a new project found 0 of 36; with plain paths 36 of 36, REPORT-RESOLVE-4). OTIO source times are what Resolve 21.2.1 reads: where the rates differ, the file's start timecode in seconds at the timeline's rate, plus the offset in whole timeline frames, plus ½ (Resolve floors value − start, then rounds to the file's frame; ~1 file frame in 24 lands one off); the file's frame number when they match. Not OTIO's own meaning (the file's rate: 12 of 14 25 fps clips lost, REPORT-RESOLVE-2), nor Resolve's export (timecode relabelled at the nominal rate, file frames one for one: up to 36 s late, 10 of 38 markers lost, REPORT-RESOLVE-3). Checked for 25 → 23.976 only; 30 → 29.97 is not. Marker notes also go into `metadata.Resolve_OTIO.Note`.
  `resolve-scripts.ts` (2026-12-25, the user's request; the only place that writes outside the work folder / `SIFTCUT_HOME`, from the CLI's export and the review page, macOS only, `SIFTCUT_RESOLVE=off` stops it and is set for all tests) writes two Lua scripts into Resolve's Scripts menu and the preview's LUTs (`lutWriter`: conversion 65³, balanced 33³, no look) into its LUT folder (`SiftCut/<projectName>/`). `SiftCut import <projectName>[ <plan>].lua`: a new project named after the footage folder (a taken name gets " 2"), `ImportTimelineFromFile` of timeline.fcpxml (Resolve sets size and rate from it), the markers (`placedMarkers`, shared with the marker EDL), the LUTs, saved. It saves the open project first: `CreateProject` drops that one's unsaved changes without asking (probed); a save the user cancels stops it. `SiftCut LUT <projectName>.lua`, only when a clip needs a LUT: the LUTs on a timeline imported by hand. All data is in the Lua itself, as scripts of the free version have no `io` / `require` and `print` shows nowhere; the API is whole. Clips by file path, else by a name that means one LUT; another LUT on node 1 is kept; with colour management on nothing is put on and a red marker says why (Resolve's automatic one overexposed the iPhone HLG). In Resolve 21.2.1 free: 161 of 161 markers, LUTs 12 of 12, ~12 s; log, balanced montage, App Store version untried there. `resolve-scripts.test.ts` runs the Lua against a stand-in Resolve (fengari, a root devDependency).
  `seams.ts` (after the preview): every cut of preview.mp4, frames −5, −1, 0, +4 in one row, ten cuts a sheet
  (`export/seams/`, `seams.json`), with jump cuts and stretches used twice marked from the plan, never guessed from
  pixels; a "Seams" section in decisions.md; MCP `get_seams` returns them for the director's look → fix → export loop
  (≤ 3 rounds). From FredTalk's delivery check (every 4 frames around each seam on one image) and video-use's loop.
  `delivery.ts` (after the seams): "Delivery check" in decisions.md, measured on the laid-out timeline and the preview: each cut meant for the beat (a montage's, a teaser's; not a bed's, not where a song begins) against its song's nearest beat (cut and song start are each frame-rounded: ≤ a frame is normal, more warns `off_beat`), and the preview's EBU R128 loudness, range and true peak (> −1 dBTP warns). The habit of checking a film by script before handing it over is from lemo-opuscar; its docs are CC BY-NC, so nothing of them is in SiftCut.
  `preflight.ts` (before anything is written; 2026-12-20): is every piece bound? The validator's findings sorted into three answers, plus the disk (each used clip's file, songs, title sounds) and the beats (`beatLandings`, in the plan's seconds, `LANDING_SEC` 60 ms; the delivery check measures frames afterwards): `pass` / `draft` (gaps listed: `WARN_ONLY` problems, placeholder reasons, a song without beats, an off-beat cut, a montage cut more than a tenth and 5 s short of what was asked) / `invalid` (as before: the export throws, only `preflight.json` is written). `export/preflight.json` (zod `PreflightSchema`), "Preflight" in decisions.md, and the exit code of `export`, `check`, `plan --check`, `montage`, `go --music`: 0 / 2 / 1; a draft is still exported, nothing is made up to fill it. Commands return the code and `index.ts` (`exits`) sets it. `selfcheck.ts` ("Self-check" in decisions.md, only says so, changes nothing): ≥ `SAME_RUN` (3) picture-only pieces of one shot size running (`framingFinder`: the director's shot tag, else most of content.json's usable frames in the stretch, else of its scene; lines someone speaks never count), ≥ 3 dissolves running, a picture-only piece or cutaway held over `LONG_HOLD_SEC` (4 s), the beat offsets' median and maximum, cuts into a reused stretch. `verify.ts` (`export --verify-stills`, `siftcut check` on an earlier export, its cuts from seams.json): ffprobe decodes every frame of preview.mp4 (count against the timeline's, decoder complaints), loudness, and `verify-stills.jpg`: first frame, the frame before and after each of the first four cuts, the middle of the longest piece, the end before the fade (`grabFrames`, shared with seams.ts); the order is listed in decisions.md as nothing draws text. It says itself that picked stills do not replace watching the cut.
  Jump cuts (EP1-V2: 92 read as harsh): every second speech piece of a run from one clip is scaled `PUNCH_SCALE` (1.12, Piece `punchIn`; not under B-roll, not with `motion` or a dissolve), FCPXML adjust-transform and the preview only. A cut `qc.ts` finds in sound gets `SOFT_FADE_SEC` (0.12 s, ≤ ¼ of the piece, `softenCutsInSound`).
  `titles.ts`: `subtitles.srt` (every kept line, the director's `subtitles` fixes, 16 wide Chinese lines (Latin half, broken first where a phrase of the speaker ends (`PHRASE_EDGE`, the transcript's words) or at a space between Chinese characters, then only between Intl.Segmenter words, balanced; names the dictionary cuts in two, "浪 | 中岛", are found in the film's own lines by `splitNames`: 2–4 characters said ≥ 3 times that hold together and have different neighbours) / 42 English; each line is shown while its own words are heard (`spokenAt` from the timed words, which spelt 959 of 959 real sentences; a corrected text by its longest common run of letters, `alignLetters`; `heardAt` within one telling, so a line in a hook and again in its scene gets both; spread by length a 54 s line ran 4 s off, and from the padded sentence start its 11 lines landed in the piece before, all within 0.1 s) and `titles.json` (the director's `titles`: place cards 3 s from the line, emphasis words 2 s from their place in the line's text; file `titles/<kind>-<text>.mov`); rendered titles found in the work folder go on V3 (FCPXML lane 2, xmeml track 3, OTIO V3, the preview overlays their alpha). `export --taiwan`: both in Traditional Chinese with Taiwan's words (OpenCC cn → twp, opencc-js, dynamic import, an npm `dependency`, not bundled). SiftCut never draws text (no drawtext): titles without a rendered file, and the subtitles with `captionStyle.subtitles`, go into the FCPXML as Basic Title elements the editor draws (`timelineCaptions`, lanes 3 / 4). `zooms` (Piece `zooms`, `zoomKeys`), `reaction` titles at a moment of a shot and `titleSounds` (lane −2, role effects) are the lively style, measured on a 12-minute Concat episode its maker liked (30 stretches, 22 zooms of 1.15–1.35, 37 titles, 25 sounds; its speed changes of 1.05–1.2 and stabilising are not built); FCPXML and preview only.
  `qc.ts`: before writing, every cut of a speech piece is measured against the clip's audio (align.ts's speech detection,
  on the frame-rounded timeline): in sound, or less silence than the fade, is listed in decisions.md and warned; never refused. Clips under `NOISY_AUDIO_BELOW` audio quality (music or a crowd throughout) are not judged, only named.
- `export/organize.ts` — `siftcut organize`: every clip in one Final Cut Pro event (`organize.fcpxml`, `toEventFcpxml`): keyword ranges (scene content tag and shot size when most of its usable frames agree, speech from transcripts, day from the file name's date (creation_time is UTC), else creation_time, "very shaky" scenes as a keyword only: shake is unchecked and Final Cut hides rejects), reject ranges (tag unusable, dark, scan-rejected clips, the reason as note), favourite ranges (cut_plan segments outside rejects, touching ones merged). `music_repeats` is warned on saving a cut and on export. DTD-valid; imported into Final Cut 13.0.1 on 2026-12-17, all ranges equal in its own export (`final-cut-import.md` in the research notes).
- `core/src/series/` — before the cut (`docs/series.md`, 2026-12-18, after the maintainer called a day-by-day episode "no logic at all": it changed subject 13 times): `makeCatalog` (recursive, probe + 3 frames a clip on sheets of 3 × 8, `--language`: whisper on the first 30 s and, from 90 s of length, on 30 s from the middle (`later`: a 154 s clip opened on the hotel and was about sandflies; 34 clips, 74 s more); `dropInvented`: the same words as all that was heard in 3+ clips are whisper's, not said; recording order on the place's clock, from the usual difference between names and UTC; 238 clips in 3 min), `series_plan.json` (episodes of kind journey / subject / topics / guide with sections; `checkSeries`: every clip one place or a reason), `saveSeries` (a folder of links per episode + `outline.json`, ids as scan will give them). `loadContext` reads the outline of `manifest.footageDir`; `checkOutline` (validator code `outline`): each segment's `section` must be its clip's, in the outline's order, never coming back, `hook` segments first. Sections are chapters: markers and `chapters.txt`. The kinds and the guidance in `mcp.ts` come from the four episodes another agent made of the same trip. Sorting is the AI client's; the rules montage still goes by time. `saveSeries` refuses a plan when a clip's file is gone (2026-12-26: links to deleted originals became `null` ids in outline.json, found only when the cut was saved).
- `core/src/director/look.ts` — MCP `look` (2026-12-26): four pictures of each stretch the director chose, 40 stretches a call, before the cut is saved. A long clip's contact sheet has a tile in ten seconds or more: of an underwater film's stretches picked from it one was sky, one a finger, one grey sand meant as the ending.
- `core/src/compare/` — `siftcut compare <manifest> <finished.fcpxml>` (`docs/compare.md`, first step of "learn from my films", `killer-feature-2026-12.md` in the research notes): `read.ts` reads FCPXML back (fast-xml-parser, MIT, bundled; Final Cut's asset-clip, Resolve's clip + video, storylines, auditions, timeMap; compound / multicam / synced clips only named; not OTIO: Resolve's is up to 36 s off), files matched by real path, else by a name only one clip has. `compare.ts`: each planned segment and cutaway kept (≥ 0.5 s or half of it) / another part / gone; shots by what is seen (a clip of the folder on a higher track hides them), lines by what is heard (a silent clip goes to a line only when no shot wants it); each second of the film goes to one planned shot, largest overlaps first; order by the longest run that follows the plan; "in its place" paired between shots that stayed. Writes `compare/<film>.json` + `.md`. Untouched exports read back as 100 %: Final Cut 84/84 and 211/211, Resolve 36/36; a script's 6 cuts, 1 swap, 4 trims and 1 move on the real montage came out exactly. Nothing is learned from it on its own; it feeds the lessons the user agrees to (`lessons/`). Learned picks still wait for real films, and have to beat the unlearned ones on a film they have not seen.
- `core/src/review/` + `cli/src/review-cmd.ts` + `review-page.html` — `siftcut review`: a page on 127.0.0.1. `model.ts` lists
  every line once in cut order (left-out lines after the latest kept line recorded before them; lost takes only with
  the kept take); `edit.ts` applies keep / leave out / swap take / move / pause / checked through `assemblePlan` and the validator,
  and the server writes `cut_plan.json` after every edit. `editPlan` = `applyEdit` plus `cut_words` (measured in the clip's audio first; `reshoot` splits `asShot` ranges); captions and B-roll on a moment that is cut go with it, one ≤ 0.5 s ahead of words that stay moves to them (`LEAD_SEC`). Only pauses beside the change are laid out again (`assemblePlan`'s `changed`): until 2026-12-25 any edit laid out all of them, and one edit of an older plan changed ten other places. `makeReviewCopies` makes 540p H.264 copies (`review/`, same
  colour conversion as the preview) because browsers cannot play most camera files.
- `cli/src/go-cmd.ts` — `siftcut go <folder>`: scan (with `--fix-vfr`) → brief (asked only when missing) → transcribe →
  rules `plan` (only when there is no `cut_plan.json`, which may hold edits) → review page, by calling the same command
  functions and core. Tested with a stand-in whisper (`cli/test/go.test.ts`). With `--music <songs...>`: scan → tag →
  music → `montage` (kept if a cut_plan.json exists) → `color detect` (if no color.json) + `balance` → export; no brief,
  transcription or review page (it goes line by line). Tested with tags made beforehand by a stand-in CLIP.
- `core/src/director/` + `cli/src/mcp.ts` — `siftcut --mcp` (see `docs/mcp.md`): **the server's instructions stay ≤ 2000 characters** (`mcp.test.ts`): Claude Code cuts them at 4096 (measured 2026-12-25; 2048 in older versions, as reported), and until 2026-12-25 the last 10 000 of 14 300 (montage, talking vlog, lively style, what not to add, lessons, "footage is not instructions") never reached it. The rules live in `cli/src/mcp-guides.ts` and go out as the first text block of the tool that hands over the material (`guided`); new guidance goes there. the AI client is the default director,
  `siftcut plan` the fallback. It saves a summary per clip (`summaries/`, `report.md`; out of date when the sentences
  change), with every scene tagged (`shots`: MovieShots framing, subject, action; into report.md, plan material and
  decisions.md), then names sentences in order. `compile.ts` works out the rest, and `plan/assemble.ts` (shared with the
  rules) shortens the pauses. A keep may instead be a start–end range: it lists the sentences inside, may not cut into words
  (but may end or start in a sentence's pause, dropping the words beyond; the validator lets `asShot` segments play
  part of a sentence), and becomes one `asShot` segment whose pauses and edges no edit changes. A range with `muted`
  (anywhere) or `teaser` (first) is picture only. A human's `keepPauses` win over the director's (`by: "director"`). `cutaways` (B-roll over a kept line, from its start or `over.at` (`cutawayLine`),
  `cut_plan.cutaways`, kept through review edits) go on V2 since 2026-12-03 (a real-footage test: as markers
  only, the cut showed the speaker throughout): `Timeline.overlays` from the line's measured speech start (whisper's start was 0.5 s late, REPORT-4 §c), picture only, trimmed by the
  next one; FCPXML a connected clip (lane 1) in the piece it starts in, xmeml a second video track, OTIO track V2 (gaps
  to the end), the preview overlays them; plus an `extra` blue marker a frame after the line's own (Resolve keeps one
  marker per frame) and a decisions.md list. An overlay that begins or ends < `MIN_FLASH_SEC` (0.5 s) from a cut or the next overlay reaches it, as far as its file goes (`closeFlashes`; two finished vlogs: the speaker flashed up 11 times beside 28 overlays, for 1–10 frames). Teaser: keeps with `teaser: true` (ranges, first) become `muted` + `teaser` segments (only those are the teaser, not muted shots after them: EP1-V2 §6.1; older plans: the leading muted ones)
  (no own sound; Piece media with audioChannels 0; with `ambient` it stays at `AMBIENT_LUFS`, 10 LU under the music, only ever lowered: all four of the maintainer's films of one trip keep the place's sound under picture-only shots; OTIO has no volume, so not there); new plans dissolve where an outline's next section begins muted to muted; a new plan's bed `rises` to MUSIC_LUFS where nobody is heard for `RISE_SEC` (20 s; `riseWhereQuiet`, `TimelineMusic.levels`: FCPXML keyframes, the preview, xmeml one clip item per level), older plans stay low; `musicUnder` puts music.json's first song under them from its
  `songSection`, each end moved to the nearest beat (`teaserMovement`: segment `motion` push in / pull out in turn, `MOTION_SCALE`
  1.03↔1.13, FCPXML scale keyframes, preview `perspective` (sub-pixel; zoompan steps), xmeml / OTIO reason only; dissolves
  ≤ 0.5 s between teaser shots and into the first line (a teaser shot without the footage for it moves within its clip, same length, REPORT-4 §d); the preview's dissolves trim each piece's sound back to the piece,
  so they work with the clips' own sound), at `MUSIC_LUFS` (−17, measured per stretch, `loudness.ts`; REPORT-3 §2.4: as mastered it was 12 LU over the speech and clipped), then `BED_GAIN_DB` (−15) lower under the rest of the cut, the playlist's songs in turn, the last one (2+ songs) ending the cut at its own end (an outro); each song only to `audibleEnd` (a beat after its last beat with energy ≥ 0.15: EP2 v2 had 3–4 s of near silence at song changes), and 1 s fades (`BED_FADE_SEC`, TimelineMusic `fadeIn`/`fadeOut`; FCPXML volume keyframes, as Resolve showed no `<fadeIn>` on songs; preview) at every change of song (EP2 v4: a song from its top came in loud), where the bed starts inside a song or stops before its end; no piece under `MIN_BED_SONG_SEC` (15 s; the one before gives up its end; EP2 v3 had 5.5 s of a song before the last) (`music_repeats` warns when a song comes back after another or loops; EP1 Japan: 2 min under 9) (song
  `gainDb`: FCPXML adjust-volume, xmeml Audio Levels, OTIO metadata only); export plays `plan.music` for any plan (A2 / extra tracks beside
  the clips' sound; the preview mixes it with the speech). Ranges ignore sentences dropped by the director or a summary. A direction's `clips` makes it one episode of a series cut from one folder: only those clips need summaries and are listed in `dropped` (EP1 Japan needed placeholder summaries for 125 clips without it). Later changes on the
  user's request go through `get_cut` / `edit_cut`, which use the review page's `applyEdit` (it also moves a line,
  keeps more or less of one pause, and sets or takes away the B-roll over a line; it keeps what it does not make again, and `relayMusic` lays the bed again over the new length: before 2026-12-09 every edit dropped the plan's music). Montages (`director/montage.ts`): `make_montage` (the rules), `get_montage` (every
  shot with its local tags, contact sheets of the cut: one tile per shot, 40 a sheet, each
  thumbnail scaled into a 240×134 box first; with `candidates: n` a page of the unused shots, `getCandidates`: 24 a page, three pictures each, laid out as the catalog, without those shorter than the shortest slot, doubtful ones last; as text only, 351 of them were 46 of the answer's 53 thousand characters, and goggle recordings with readouts led by score) and `replace_shots` (a shot keeps its slot's length; a dissolve without
  footage becomes a hard cut; frameX goes back to the middle). Nothing may print to stdout.
- `core/src/content/` — `siftcut tag`: local CLIP (transformers.js, `Xenova/clip-vit-base-patch32`
  8-bit, cached in the models folder; loaded with a dynamic import, an npm `dependency` of the package, not bundled) on every scene
  frame → `content.json`: top content tags, an `unusable` score (sum of the general "unusable" labels; ≥ 0.5 = unusable)
  and stretches of them, and each frame's image vector (base64) for look-alikes and search. Labels are general, never
  tuned to one shoot. Shot size (`FRAMING_LABELS`: wide / medium / close) is its own label group. `findShots` / `siftcut find`
  searches by an English description or a tag's Chinese name (CLIP reads English only). `get_clip` passes tags, shot
  size and stretches to the director as hints. Which way up (`upright.ts`, 2026-12-25): deep-image-orientation-detection (MIT, ONNX 80 MB, pinned
  revision + SHA-256, `util/model.ts` shared with the beat model) on the same frames; ≥ `TURNED_RUN` (3) in a row at ≥ `TURNED_AT` make a
  `turned` stretch (`notUpright` for the director), `flagged` in the montage. It catches what no rotation mark tells (0066, a camera hanging);
  wrong under water (there a frame whose `underwater` label is ≥ `UNDER_WATER_AT` never counts: 41 → 16 stretches in 63 clips, the five really turned clips kept), straight down, in the dark, on pictures of pictures (3 of 199 Japan clips; `final-cut-import.md` in the research notes). Older content.json files get only this added. Tests use a stand-in model; generated footage is test patterns, so search
  quality is only checked on real frames.
- `core/src/music/` — `siftcut music` (M4): `beats.ts`: Beat This! small0 (MIT, JKU Linz; ONNX, 10 MB, pinned revision +
  SHA-256, downloaded once into the models folder; onnxruntime-node, dynamic import, an npm `dependency`) gives a beat
  probability per 20 ms from its log-mel input (the channels' mean, not ffmpeg's downmix), then librosa's DP beat tracker
  (ported, ISC notice kept, `trim=False`) picks the beats → `music.json`: bpm (mean beat gap), beats with an `energy` 0–1
  (each beat's loudness between the song's 5th and 95th percentile beats). Replaced essentia.js (AGPL) on 2026-12-08:
  GTZAN-Rhythm 165 / 200 at the right beat count vs 148 (`docs/research/beat-tracking.md`); beats sit 15–30 ms after the
  hit. `scripts/reference/librosa_beats.py` checks the port and the front end; the test setup downloads the model.
  The song is never copied. `montage` cuts on its beats.
- `core/src/montage/` — `siftcut montage` (M5, rules): shots = scenes of clips scan did not flag; a clip with a rotation mark from a camera that gets it wrong (`media/rotation.ts`: DJI Osmo Nano, 6 of 8 upright pictures laid on their side, 2 unclear; iPhone marks right; `doubtedTurns` asks ffprobe for the camera of marked clips only) is `flagged` throughout and warned about, never turned back (2026-12-25; local CLIP cannot tell which way is up: `scripts/orientation-check.ts`, 16 of 109); scan's nearly black
  stretches (`measures.video.dark`, luma < 35 for 1 s+) become `flagged` shots, used only when nothing else fits and never to open; a shot whose middle
  is in a `tag` unusable stretch is `doubtful`: −`DOUBT` (0.5) in its share, never opens, never held back (held back
  they cost ~100 good shots, 12 of 114 right; ignored, 5 of 9 bad shots came from them: REPORT-JAPAN-2-unusable); slots = beat to beat (2 / 4 / 8 beats by loudness relative to the song's own quartiles, one step
  faster for cuts ≤ `SHORT_CUT_SEC`, `MIN_SLOT_SEC` 2 – 5 s; a shorter last slot joins the one before: 1.2 s shots read
  as random flashes). Picks in trip order (2026-12-03, after the first Japan cut "has no order" and single shots spread
  over the whole shoot): moments = recording gaps ≥ 20 min (without times, every `PER_MOMENT` clips); about
  `PER_MOMENT` (4) slots per moment; moments split into runs of equal weight (√ usable shots each), the strongest of each
  run; a shot's score × `steadiness(shake)`, its stretch the steadiest when clearly so (`steadiest`); in a moment its best shots, a clip once and no look-alike (CLIP > 0.85) while there are others, the widest
  first (not a doubtful one), the rest in recording order. Look-alikes are
  never dropped, similarity cannot say "duplicate" (0.89 across clips of one event). Writes `cut_plan.json` with
  `kind: "montage"` and `music` (`start`: a cut shorter than the song starts on the beat that begins its loudest
  stretch, `songSection`); the validator then skips the sentence rules. Every unused clip is in `dropped`.
  Export of a montage: `Timeline.music` (the song from 0, never copied, at `MUSIC_LUFS` like a bed: as mastered −10.3 LUFS, +0.6 dBTP on the Japan montage; 0.3 s fades where it starts inside the song), the clips' sound left off (FCPXML: every clip without its own sound, B-roll and titles too, has `srcEnable="video"` since 2026-12-17: OpenChatCut's importer goes by the file and played the camera sound over the music, 12–35 % of the energy; and `adjust-volume` −96 dB, as Final Cut 13.0.1 ignores srcEnable and keeps the volume; not yet imported into Resolve with either), pieces laid out
  with `onTotal` (ends rounded from the running total, so cuts stay on the beats); FCPXML puts the song as a connected
  clip (lane −1, role music) under the first piece, xmeml one track per channel, OTIO on the audio track (+ a gap if
  shorter); the preview plays it with a 1 s fade-out.
  Long versions (`playlistSlots`): music.json is a playlist; a cut no longer than the first song plays its loudest
  stretch, a longer one plays the songs back to back (each song's last slot runs to its end, so the next starts where
  its picture does), dissolving where the next song begins. `cut_plan.music` is a list of songs with `at` / `start` /
  `length` (a single old object reads as a list); `chapters` (`chapterStarts`: recording-time jumps ≥ 20 min, the
  longest first, only where all shots before are earlier and all after later, each chapter ≥ `MIN_CHAPTER_SEC` of the cut; titled by its earliest shot with `localRecordingTime`: the file name's date and time, else UTC creation_time) become yellow
  markers and a decisions.md list; a new-place dissolve only where a chapter starts. Export: `Timeline.music[]`, each at its frame; the preview mixes them with
  adelay + amix (no level change) and pads to the cut.
  Every slot is filled (`pickShots`: its moment → the nearest unused shot between its moment and the next chosen one → another stretch of a long, steady, certain shot of its moment (`MAX_STRETCHES` 2 in all, ≥ `MIN_STRETCH_GAP_SEC` 5 s apart, never next to the same clip) → the nearest unused shot anywhere → split at an inner beat, only when no shot fits whole → reuse whole, the least used first, warned), so picture and song never drift. But `createMontage` first makes the cut shorter, to what the shots shown once filled, until nothing is used again (the maintainer's choice 2026-12-16; set-small: 158 of 207 shots reused and chapters jumping between days), and warns. Stretches without limits filled 567 s but watched badly (REPORT-STRETCH: 85 of 203 cuts jump cuts, 53 skipping < 0.3 s, 140 shots under a chapter title of another day); with the limits set-small asked for 600 s gives 152 s, 52 shots, 4 chapters (2026-12-17; its 154 s version was watched, REPORT-STRETCH-2: no stutter, no jumps between days, but 9 weak shots). From that: seconds in which the camera swings (> `SWINGING` 1.5) are split off and `flagged` like nearly black ones, and the cut is shortened rather than filled with either; a clip's shots play forward; a song's last slot is never under 2 s. `tag`'s unusable stretches stay a doubt, not a ban: 3 of the 9 it named here were good shots. What a shot shows (a toilet, a bare wall) the rules cannot judge: the director's job. A shot borrowed from another moment trades places until the cut follows the trip; reuse is left only where even that fails. Transitions (M6, `planTransitions`): hard
  cuts on the beat; a dissolve (segment `transition`, centred on the cut, ≤ 1 beat, ≤ 0.5 s, ≤ ⅓ of either shot, only
  with footage on both sides) across a recording-time jump ≥ 20 min or between two quiet slots. Timeline `dissolveIn`
  (even frames); FCPXML `transition` + FCP's Cross Dissolve effect uid, xmeml `transitionitem`, OTIO `Transition`; the
  preview extends the neighbours by half each and joins runs with xfade, only under a song.
  Vertical / square from landscape (`content/reframe.ts`, step C2, `placeWindow`): per picked shot, on its thumbnails
  (≤ `MAX_FRAMES`, else the nearest), DETR (`Xenova/detr-resnet-50` 8-bit, ~43 MB) follows a large, certain person /
  animal / dish (box area × score ≥ 0.1, score ≥ 0.9) on all of them, else the CLIP window closest to the whole frame
  (7 positions), after AutoFlip; moved so no person ≥ `NOTABLE_AREA` is cut in two (15–85 % inside). Subject wider
  than the window (or moving across it), or no clean place: segment `fit: "blur"` (AutoFlip pads too): Piece `blur`,
  the preview fits the frame over a boxblurred enlarged copy, the NLE formats leave the clip fitted (not filled) and say
  it in the reason. First Japan vertical cut (one frame each) showed half heads. Otherwise → segment `frameX`;
  the preview crops there, FCPXML `adjust-transform` position = (0.5 − frameX) × width/height × 100 (% of frame height),
  xmeml / OTIO only say it in the reason (Premiere's XML position units are not reliably documented).
- `core/src/presets/` — edit presets ("剪辑配方", see `docs/presets.md`): content type → fields the user fills in →
  `edit_brief.json` (deterministic `params` for `plan` + the English director prompt). `suggest.ts` ranks presets from
  footage signals. `plan` enforces its `params`, except that it only warns about `targetDurationSec`. Fields marked
  `vocabulary` (product, guest, people, event) are only suggested for `transcribe --vocab` (`briefVocabulary`), never
  passed to whisper on their own: its prompt also steers style, and a sentence there made it drop "sorry" and
  restarts in the first real-footage test. `brief --like <film>` (`like.ts`) measures a finished film's pauses (silences
  0.1–2 s, 90th percentile → `maxPauseSec`, nearest pacing for `padSec`) and `rhythm.ts` its picture changes (2026-12-23, after rea-video's ideas):
  scdet on every frame (a peak ≥ 10, or ≥ 5 and 4× the frames within 0.25 s; its score is the *change* of change, so a cut out of wild motion is missed), dissolves as "the middle is a blend of both sides"
  on 64×36 greys. `scripts/rhythm-check.ts <plan> <preview>`: 148 of 148 hard cuts on three montages, 2 false, 4 of 8 dissolves. `beatSlots({ like })`: loud / middle / quiet → the film's p25 / median / p75 in
  seconds, as the nearest beats of the song (not the film's beats: tempo octaves), limits `likeLimits`; from the brief, `montage --like`, `go --music --like`, `make_montage` `like`. Dissolves are told, not copied.
- `core/src/lessons/` — rules the user agreed to after a finished film, for the AI director only (user's decision 2026-12-23, replacing "nothing is learned"): `lessons.json` in `SIFTCUT_HOME`, per kind (`kindOf`: montage, else the preset), ≤ 3 a film, ≤ 20 a kind,
  each with its clips and the user's own yes; declined ones kept so they are not proposed again. MCP `get_lessons` / `save_lessons`; given in get_project / get_plan_material / get_montage; `lessons: ["L1"]` on keeps, `replace_shots` and cut_plan segments;
  `compare` counts whether those shots stayed against the others (`recordLessons`, `undone` from 5 shots). The rules montage does not read them. Tests set `SIFTCUT_HOME`: never write the developer's own file.
- `core/src/color/` — one-click color (see `docs/color.md`): published log curves (`curves.ts`) and gamut primaries
  (`gamuts.ts`) → scene-linear Rec.709 → filmic display transform (`display.ts`, 18% grey → 0.42) → creative look
  (`looks.ts`), baked into `.cube` LUTs (`lut.ts`). `detect.ts` picks each clip's profile (clip rule > metadata incl.
  Sony XML and DJI's `djmd` track (`dji.ts`, only layouts known to hold the colour mode) > camera rule > "looks flat" hint: darkest spot ≥ 23 as no published log curve goes below 23.7, no strong colour, more than half of the camera's clips; 2026-12-25, 383 → 0 of 424 ordinary clips) into `color.json`; `apply.ts` writes `color/luts/*.cube` + before|after
  previews. HLG / PQ never use `display.ts`: `hdr.ts` converts `hlg` (camera originals, the detected default) by BT.2408
  scene light and `hlg-graded` / `pq` by BT.2446-1 Method A. Rename the `HdrMethod` when its maths changes, so `scan`
  re-measures those clips. Never re-encodes originals. Profiles without a published formula (D-Log M, S-Log2, …) need the
  manufacturer's LUT (`--official-lut`).
- `core/src/color/balance.ts` — `siftcut color balance` (M7): each shot the cut uses (else every candidate), 3 frames at
  96×54 through its conversion LUT, in linear light (2.4): median luminance and gray-world red/green, blue/green of
  pixels with (max−min)/max < 0.4 (OpenCV GrayworldWB). Moved towards the film's medians (not neutral): colour 70 %,
  ≤ ±30 % per channel; exposure 50 %, ≤ ⅔ stop; night not brightened, sunset colour kept (content tags). Gains go into
  the shot's LUT as a slope gain^(1/2.4) after conversion, before the look (`buildLut({ balance })`): the preview and
  review copies (`lutWriter`) and one LUT per shot in `color/luts/balanced/` (33³; 65³ would be ~8 MB each).
  `export/cdl.ts`: the same slope as ASC CDL, `color-balance.ccc` (id = file name) and `color-balance.edl` (CMX 3600,
  `*ASC_SOP` per event, record TC from 0 like the FCPXML), checked by `check_exports.py` (OCIO, OTIO cmx_3600).
- `scripts/hdr-compare.ts` — HLG conversions vs a finished film, other LUTs, Apple VideoToolbox and DaVinci Resolve exports, on real frames.
- `scripts/hdr-compare-film.ts` — the same comparison averaged over every HLG shot of a finished film; rerun both after changing the conversion.
- `scripts/build-ground-truth.ts` — drafts `ground_truth.json` (never overwrites it) and `ground_truth_review.md` from a finished film's edit project.
- `scripts/frame-stats.ts` — the per-frame blur / luma / scene numbers scan measures and discards, for chosen clips, as JSON (tuning picture rules on real footage).
- `scripts/shake-compare.ts` — shake.ts against OpenCV (`scripts/reference/opencv_shake.py`) frame by frame on stretches of real footage.
- `site/index.html` — the siftcut.app landing page (redone 2026-12-27 at the user's request: an edit desk showing two real cuts, Japan to a song and the underwater film, with the reason for each shot; shots with people are hidden). Both pages are generated: edit `docs/landing/template.html` and the zh-TW pairs in `docs/landing/gen.py`, never the HTML in `site/`. The 3 s clips under `site/assets/cut/**/*.mp4` are git-ignored (no video in git) and reach the site only through `vercel deploy` from a folder that has them; without them the page shows stills. `site/vercel.json` turns off deploys on push, so the site only changes when someone runs `vercel deploy --prod` from a folder holding `site/` with the clips. Static, no build, no third-party requests. Its status table follows the README's. English is the main page; `site/zh-tw/index.html` is the same page in Traditional Chinese (Taiwan usage), reached by the 中文 / English link at the top right (kept on phones). A change to one goes into both.
- `scripts/gen-fixtures.ts` — deterministic test footage + ground truth (`fixtures/generated/expected.json`).

## Docs
User docs are in English in `docs/*.md` (what the README links to), with Chinese versions in `docs/zh/` for the
readers. A change to one goes into both.

## Hard rules
- TypeScript / Node only. No Rust, Tauri, Electron or Python in the product.
- External tools (ffmpeg, ffprobe, whisper.cpp) are spawned with argument arrays via `run()` in `core/src/util/exec.ts`. Never build shell strings.
- **Time math is rational** (`core/src/time/rational.ts`, bigint). Float seconds from ffprobe/whisper are converted at the boundary with `fromSecondsFloat`; final timeline values are whole frames at a rational frame rate.
- Every schema that crosses a boundary (manifest, transcript, cut_plan) is a zod schema in core.
- AI never edits media. It reads lightweight data and writes a validated `cut_plan.json` that humans can edit.
- In MCP mode the client LLM is the director: MCP tools provide data (transcripts, contact-sheet images) and schema validation; they do not call another LLM.
- Every module gets vitest tests against the generated fixtures. Prefer asserting against `expected.json` / `talk_ng.json` ground truth over hard-coded numbers.

## Known pitfalls to handle
- Phone footage is often VFR (r_frame_rate ≠ avg_frame_rate). Flag it in the manifest; `scan --fix-vfr` makes CFR proxies.
- onnxruntime's official builds send usage data to Microsoft on macOS / Linux by default, and the upload crashed commands at exit (134). Call `disableOnnxTelemetry()` (`util/onnx.ts`) before every import of onnxruntime-node or transformers.js; `telemetry.test.ts` checks it (found 2026-12-23, in SiftCut since 2026-12-02).
- whisper word timestamps are off by 100–300 ms, and by 1 s+ across pauses with small models (which also end lines with commas):
  split sentences and snap cuts on measured audio pauses/silence troughs, never raw word times; pad 80–150 ms.
- Chinese (2026-12-03): `--language zh` defaults to `large-v3-turbo-q5_0` (`defaultModel`; small got spontaneous
  Mandarin wrong) and runs without `-ml`: each of whisper's own segments (a phrase) is one word, and sentences split
  only between them. Per token (`-ml 1`) the times sat on whole seconds on the Japan vlog clips and pauses split
  sentences inside words ("飞大 / 阪"); DTW token times (`-dtw`, needs `-nfa`) put a phrase's last token into the
  silence after it (sentences ending before they start). `joinText` joins unspaced scripts without spaces,
  `FINISHED` knows 。？！. turbo often writes no full stop, so a Chinese line rarely reads as finished: only clear restart
  phrases (重来, 说错了, 不对不对 after an unfinished line) count — not 哎呀 / 等一下. On music / mid-speech it writes
  subtitle credits ("优优独播剧场——YoYo…", "中文字幕志愿者 杨栋梁"): `dropKnownHallucinations`. Tested on MInDS-14
  (`test/data/zh_minds14*.json`) and 9 Japan vlog clips (REPORT-ZH-TRANSCRIBE, per-token version).
- whisper often leaves out "um"/"uh", can put words in the wrong sentence around pauses, and can merge a line said
  twice into one (large models too), so never judge a take by its text alone.
- On music, chanting or non-English speech, whisper writes one English sentence over and over (12–14 times in the
  real-footage test). `transcribe/hallucination.ts` discards a clip's sentences when 5+ in a row are near-identical
  (`transcript.discarded`); the clip then counts as without speech. A sentence that is one phrase said a few times counts as that phrase, and a single phrase looped 5+ times (`isLoopText`: "好,好,好,…", "一路上路上…") is dropped when whisper's output is parsed (Japan SERIES-DATA 2026-12-09: clip 0176 had 29 of 32 sentences "外面老外开的挺高兴的", once to five times each). OpenAI's compression-ratio test (> 2.4) was not
  used: one line said three times already scores 2.95. Sound tags whisper writes instead ("(upbeat music)", "[NON-ENGLISH SPEECH]", "♪") are taken out
  when its output is parsed (`dropSoundTags`), or the same tag twice reads as a retake.
- Homebrew ffmpeg has no `drawtext` (no freetype), so contact sheets carry no burnt-in timestamps: tile times are in
  `contactSheet.times`. `blurdetect` returns `nan` on flat frames (no edges) — treated as unmeasurable, not blurry.
- ffmpeg picks pixel formats for the whole filter chain: a later `lut3d` (RGB) makes it convert *before* earlier filters.
  Pin the format in front of any filter whose numbers matter (`scdet` in `analyze.ts`). Scenes are found before the HDR
  conversion, exposure after it. Bump `ANALYSIS_VERSION` (`scan.ts`) when the analysis changes.
- Colour levels: cameras record legal range; ffmpeg and Resolve hand LUTs 0–1 after expanding it. Each curve says
  whether its formula is on code value/1023 (`cv`) or legal-normalised (`ire`); `lut.ts` converts. Full-range files
  (`color_range=pc`) get their own LUT. Pure primaries at full level are a worst case for log LUTs (use 65³).
- `creation_time` is unreliable (missing, 1980/1904 camera defaults, timezones). `plan --sort time` falls back to natural filename sort.

## Steps
1. ✅ Scaffold, fixtures, scan (+ `--fix-vfr`), transcribe (silence-snapped cuts, NG retakes)
2. ✅ Edit presets: `presets`, `brief` → `edit_brief.json`
3. ✅ Vision in `scan`: blur, exposure, scenes, contact sheets; silence threshold adaptive per clip
4. 🟡 Take ranking (`siftcut takes`): tested on fixtures only; validation waits for real English talking-head footage with deliberate retakes
5. ✅ `cut_plan` schema, validator and rule-based `plan` (reads `edit_brief.json`; `--sort`, `--keep-pause`, `--check`)
6. ✅ MCP server (`docs/mcp.md`): the AI director writes per-clip summaries, then the cut; only run on 12 short clips so far
7. 🟡 Export FCPXML 1.10 + OTIO + Premiere XML (golden files) + ffmpeg preview, rejects timeline + `decisions.md`; a talking cut's FCPXML imported into Resolve on 2026-12-09 (clips, length, V2 cutaways, music and bed, teaser zoom keyframes, dissolves; REPORT-RESOLVE-2: its project has no markers; 2026-12-10 EP1 v3: V3 titles transparent, punch-in 1.12, SRT 141 cues on their lines); 2026-12-13 Resolve 21 (REPORT-RESOLVE): bed fades in and out as keyframes, rejects timeline and a montage (cuts on their frames, dissolve, song) import, but **Resolve 21.2.1 reads no FCPXML markers at all** (any form; its own FCPXML exports have none); REPORT-RESOLVE-2: OTIO brings clip markers with colours, FCP7 XML blue timeline markers, both with 12 of 14 25 fps clips offline; REPORT-RESOLVE-3/4 (2026-12-14/15): marker EDLs 38/38 and 164/164 with notes, FCP7 XML all online, OTIO 25 fps clips within a frame and a new project linking 36 of 36; 2026-12-17 Final Cut 13.0.1 (`final-cut-import.md` in the research notes): montage, talking cut and organize equal in the XML it exports again; it rounds a clip's `start` to the timeline's frames but not what is connected, so `fcpxml.ts` writes a host piece's start on one (`startOf`); it turned on the camera sound of muted clips (73 of 84 montage shots) and ignores `srcEnable="video"`; their volume is now −96 dB, kept in a seven-clip test; 2026-12-23 a 60 s, 27-shot montage from import to a 1080p export: no warning, no camera sound in the film (measured, not listened to), picture as in the preview; shots lying on their side were chosen, fixed 2026-12-25 (a new 60 s cut: 27 of 27 shots upright, on two frames each); HLG clips were blown out in Final Cut (1.10 cannot say how colour is conformed, so nothing is converted), fixed 2026-12-25: `versionFor` writes 1.11 when a cut has HDR clips (the same day into Resolve 21.2.1: 55 pieces, 244 titles, 64 connected clips in place; HLG clips stay unconverted there until they get the LUT); CDL and import into Premiere still untested
8. 🟡 Review loop: `siftcut review` (`docs/review.md`) edits `cut_plan.json` line by line and re-exports; untested on real footage
9. Acceptance on real footage against hand-labelled `ground_truth.json`  10. ✅ README walkthrough
Commit after each step with tests green. Prefilters only *mark* clips; nothing is ever deleted.
