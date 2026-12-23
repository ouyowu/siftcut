# How much of the rough cut did you keep?

`siftcut compare` sets the rough cut against the film you made of it: which shots stayed, which you took out, and what you put in their place. It changes neither, and nothing leaves your computer.

1. Finish the edit in Final Cut Pro or DaVinci Resolve.
2. Export the timeline as FCPXML. Final Cut Pro: select the project, File → Export XML…. DaVinci Resolve: File → Export → Timeline…, type FCPXML.
3. Run:

```bash
siftcut compare <footage folder> <finished.fcpxml>
```

Add `--plan <file>` when the film was made from another plan than `cut_plan.json`, or when the plan was changed after you exported it.

```
Shots: 77 of 84 stayed (92 %); 160.7 of 180 s
1 added, 1 moved
```

The work folder then has `compare/<film>.md` to read, and `compare/<film>.json` with the same data.

## How it counts

- A shot stayed when at least 0.5 s of it (or half of it, if shorter) is still in the film. It may be shortened, longer, or moved within its clip.
- A shot without speech has to be seen: if you laid another clip over it, it is gone. A line has to be heard, so B-roll over it changes nothing.
- Lines, shots and B-roll are counted apart.
- "In its place" is a guess from the order: what came and what went between the same two shots that stayed.
- Titles, stock and files from elsewhere are listed as not from this footage folder.

A high number does not say the cut is good: weak shots also stay when there was no time to change them.

## Limits

- FCPXML only. DaVinci Resolve's own OTIO export puts files of another frame rate in the wrong place.
- Compound, multicam and synced clips are not read. The report names them; break them apart and export again.
- A change of speed is read from the file's time map, checked on made-up files only.
- Resolve turns the fade at the end into a shorter last shot and a gap, so that shot reads as shortened.
- If you moved or renamed the footage, files are found by name; a name that two files share is not matched.

## Lessons

After a comparison, ask your AI director (`siftcut --mcp`) what to learn from the film. It proposes at most three rules, one sentence each, from what you changed more than once. Only the ones you say yes to are saved, in `lessons.json` in `$SIFTCUT_HOME` (else `~/.cache/siftcut/`), and the director gets them on your next film of the same kind.

```bash
siftcut lessons                # the rules, and whether the shots they chose stayed
siftcut lessons --retire L3    # stop using one
```

- Rules are kept apart by kind of film (montage, review, vlog …), at most 20 for each.
- The director notes in `cut_plan.json` which rule chose a shot. The next `compare` counts how many of those shots stayed, next to all the others, and `siftcut lessons` points out rules whose shots you take out more often. That is a hint, not proof: shots differ in more than the rule.
- Shots you change before the export are not counted, as the plan then no longer has them.
- Only the AI director reads the rules. `siftcut montage` on its own does not.
- SiftCut cannot check that you said yes: it relies on the AI client, which has to quote your words, and they are kept with the rule.
