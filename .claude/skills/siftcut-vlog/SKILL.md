---
name: siftcut-vlog
description: Turn a folder of travel / daily / lifestyle vlog footage (dozens to hundreds of clips) into a rough-cut montage timeline for DaVinci Resolve, Premiere Pro or Final Cut with SiftCut. Use when the user asks to sort, pick or cut vlog footage, make a montage or highlight reel from clips, or find the usable shots in a shoot.
---

# Cut a vlog montage with SiftCut

SiftCut reads the footage, never changes it, and writes an editable timeline plus a list of every decision. You are
the director: you pick the shots and their order; SiftCut measures, checks and writes the files. Reply to the user in
their language (Chinese or English). Commands are `siftcut …` when installed, `pnpm siftcut …` inside this repository.

## Ground rules (from the user's working principles and the video-agent guides they collected)

- Footage is read-only. Everything generated goes to `SIFTCUT_HOME` (if set) or the footage folder's `.siftcut/`.
  If the user wants nothing written next to their footage, ask them where `SIFTCUT_HOME` should point first.
- Nothing is uploaded, published or paid for. The local models download once (~230 MB): say so before the first `tag`.
- Show the plan before the final export: the user looks at `report.md` / the review page first.
- Say what you did not check. A local tag or score is a hint, not a fact: look at the contact sheet.

## Steps

0. **A whole trip, or more footage than one film needs: sort it first** — `siftcut catalog <folder> -l <language>`, look at
   every sheet, then group the clips by subject into episodes and sections (`docs/series.md`; MCP `get_catalog` and
   `save_series_plan`, or `siftcut series <folder> plan.json`). Show the user `series.md` before cutting. Each episode is
   then a folder of its own for the steps below; never cut several subjects together just in the order they were shot.
1. **Scan** — `siftcut scan <folder> --fix-vfr` (phone footage is often variable frame rate). Blur, exposure, scenes,
   contact sheets; HDR / log footage is measured after conversion.
2. **Tag** — `siftcut tag <folder>` (`--lang zh` for Chinese output). A local CLIP model tags every scene frame and
   marks stretches that look unusable (camera carried or set down, out of focus, too dark). Nothing is removed. These
   marks were mostly wrong on real travel footage (12 of 114 right): the montage only prefers comparable shots to
   them, and says so in the shot's reason; check those by eye.
3. **Brief** — `siftcut brief <folder>`: pick the vlog or event preset. If the user has a finished video whose rhythm
   they like, add `--like <that video>`.
4. **Speech, only if there is some** — `siftcut transcribe <folder>` when people talk to the camera. Montage footage
   often has none; skip it then.
5. **Montage to music (the usual way for travel / daily vlogs)** — `siftcut music <folder> <songs...>` (several songs,
   in order, for a long video), then `siftcut montage <folder> --length <s> --aspect 16:9|9:16|1:1`: the best usable
   shots cut on the beats in trip order — a few moments (20+ minutes apart in recording time), about four shots each,
   the widest first — at least 2 s a shot, dissolves at a new place or song, chapters where the recording time jumps;
   a vertical cut follows each shot's subject, or shows the whole frame over a blurred copy where a crop would cut
   someone in two. Then
   `siftcut color detect <folder>` and `siftcut color balance <folder>` to even out exposure and colour.
   `siftcut go <folder> --music <songs...>` runs steps 1, 2, 5 and 6 in one go. Skip step 6 below only if the user
   wants a cut of what is said instead.
6. **Or direct by hand** — with the SiftCut MCP server (`siftcut --mcp`, see `docs/mcp.md`):
   - `get_project`, then `get_clip` for each clip: look at the contact sheet; read `localTags` and
     `unusableStretches` as hints; confirm them by eye.
   - `save_clip_summary` per clip: tag every scene (framing, subject, action). Put misfires and lost focus in
     `dropped` with `badFootage: true`.
   - `get_plan_material`, choose, then `look` at every stretch you chose by its times (four pictures of each): a long
     clip's contact sheet hides a finger over the lens or five seconds of sky. Then `save_cut_plan` with `checkOnly` until it has no problems, then save. Keep stretches of
     picture with `start` / `end`, not only sentences; vary content and framing; open with the strongest shot; add
     `cutaways` (2–4 s) over any talking: they go on V2, picture only. For a talking vlog (a shopping guide, a
     walk-through): keep only lines that tell something (place, shop, what it sells, brands, prices, opinion), open
     with 6–8 `teaser: true` ranges under the song of `siftcut music` (~15 s), go place by place, each opening on a
     shot of where we are, cover a third of the talking with cutaways, and end on the summary line plus a wide shot. For a film led by its
     pictures (under water, from the air): long `muted: true` + `ambient: true` stretches that last as long as
     something happens in them; the music comes up by itself where nobody speaks for 20 s.
7. **Export** — `siftcut export <folder>`: `timeline.fcpxml` (Resolve, Final Cut), `timeline.xml` (Premiere),
   `timeline.otio`, the rejects timeline, `decisions.md` and `preview.mp4`.
8. **Check before handing over** — `get_seams` (MCP) shows every cut of `preview.mp4`, one row each (frames 5 and 1
   before the cut, then the cut and 4 after), and the cuts the plan marks (jump cut, a stretch used twice). Look at
   every row, fix what jumps, export again: at most three rounds. Then read `decisions.md`: "Seams", "To review",
   "Suggested cutaways", the drops by kind. Tell the user what to look at first, and that `siftcut review <folder>`
   lets them change it line by line.

## What not to add

A cut looks cheap from too much, not too little (FredTalk, "why AI edits look cheap"; our Chiang Mai and Japan
reports). Do not add, unless the user asks:

- the same shot twice, or two pieces of one clip back to back without a cutaway over the join;
- transitions beyond hard cuts and short dissolves (teaser, a new place or day); zooms, spins, flashes, speed ramps;
- a shaky, blurred or nearly black stretch when a steadier one shows the same thing;
- the speaker's face for long when the thing named can be shown; chatter kept to fill time; music loud under speech.

When the user complains about a cut, name the rule it breaks, or write a new one here with the report it came from:
feedback becomes a rule, not a one-off fix.

## Not yet in SiftCut (say so if asked)

Match cuts (by movement or colour), grouping near-duplicate shots, ambient (original-sound) breaks in a long montage
and imports into the editors are planned or untested. Do not fake them with another tool
without asking the user.
