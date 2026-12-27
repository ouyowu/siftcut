# AI as director (MCP)

The AI director is the default way to edit. If you don't want to use AI, use the rule-based `siftcut plan`.
SiftCut itself calls no AI model. The AI client you use (for example Claude Code) decides what to keep, in what order, and why. SiftCut works out and checks the cut points, pauses and durations.

## Install (Claude Code)

```sh
claude mcp add --scope user siftcut -- <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

That line is for SiftCut run from source: clone the repository, run `pnpm install` in it, and put its full path in place of `<repo>`. SiftCut is not on the npm registry, but if you installed the release package (`npm install -g` with the `.tgz` address, see the [README](../README.md#install)), the command is just `siftcut --mcp`: `claude mcp add --scope user siftcut -- siftcut --mcp`, and in the JSON entries below `"command": "siftcut", "args": ["--mcp"]` (give the full path that `which siftcut` prints if the app does not find it). `--scope user` makes it work in every folder. After installing, restart Claude Code and type `/mcp` to check that it is connected. After updating SiftCut, reconnect it with `/mcp` (or restart): a running server keeps the old tools. Other MCP clients use the same start command (stdio).

## Install the montage skill (any client that reads skills)

```sh
npx skills add ouyowu/siftcut
```

This adds `siftcut-vlog`: the steps for a music montage (scan → tag → music → montage → export), run with the
`siftcut` command line, without the MCP server. SiftCut itself must be installed.

## Install (Gemini CLI, Antigravity)

Both read the same JSON entry. Put the repository's full path in place of `<repo>` (`~` is not expanded):

```json
{
  "mcpServers": {
    "siftcut": { "command": "<repo>/node_modules/.bin/tsx", "args": ["<repo>/packages/cli/src/index.ts", "--mcp"] }
  }
}
```

- **Gemini CLI:** add it to `~/.gemini/settings.json` (every folder) or `.gemini/settings.json` (one project), restart,
  and type `/mcp` to check.
- **Antigravity:** agent panel menu → MCP Servers → Manage MCP Servers → View raw config, and add it there.
- If the server doesn't start, the app may not find Node: add `"env": { "PATH": "/opt/homebrew/bin:/usr/bin:/bin" }`
  to the entry.

Gemini CLI can also write the entry itself (tried with 0.73.0 on 2026-12-27, project scope in a scratch folder: it
wrote exactly the entry above):

```sh
gemini mcp add --scope user siftcut <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

Without `--scope user` it writes to the current folder's `.gemini/settings.json`, and refuses in a folder Gemini does
not trust. The Antigravity steps are from its documentation in December 2026 and have not been tried with SiftCut. A
whole cut directed from Gemini CLI has not been made either.

## Install (Codex CLI)

```sh
codex mcp add siftcut -- <repo>/node_modules/.bin/tsx <repo>/packages/cli/src/index.ts --mcp
```

Tried with codex-cli 0.178.0 on 2026-12-27: it answers `Added global MCP server 'siftcut'.`, writes the entry to
`~/.codex/config.toml` as `[mcp_servers.siftcut]`, and `codex mcp list` shows it as enabled. A whole cut directed from
Codex has not been made.

## Usage

1. First run `siftcut scan`, `transcribe` and `brief`.
2. Tell the AI: "Use siftcut to make a rough cut of `/full/path/to/footage-folder`."
3. The AI goes through the footage clip by clip (text and contact sheets) and saves it as `summaries/<clip>.json`, also updating the readable footage report `report.md`. Every shot (scene) gets tagged: framing, subject, action. The tags go into the report and the exported `decisions.md`, for finding B-roll.
4. The AI puts the whole film together from the summaries, and after it passes validation it is written to `cut_plan.json`.
5. Run `siftcut export <footage-folder>` and watch the preview, or import into DaVinci Resolve.

To compare with the rule-based version: first make a copy of the AI's `cut_plan.json`, then run `siftcut plan <footage-folder> --force`. `export --plan <file>` exports any plan, into a separate folder.

## Tools

AI clients shorten what a server says about itself (Claude Code keeps the first 2048 or 4096 characters, depending on its version), so that text only names the steps. The rules for a step come with its material: `get_catalog` begins with how to sort a trip, `get_project` with how to go through the clips, `get_plan_material` with how to build the film, `get_montage` and `get_lessons` with theirs.

| Tool | What it does |
|---|---|
| `get_catalog` | Before any cut, for a whole trip: every clip on contact sheets with its first words (after `siftcut catalog`; see [series.md](series.md)) |
| `save_series_plan` | Checks and saves the trip sorted into episodes and sections; each episode becomes a folder of links with its outline |
| `get_project` | The edit preset and the list of clips |
| `get_clip` | One clip's sentences, pauses, picture quality and contact sheet image; once `siftcut review` has run, also `video`, the path of its small review copy; once `siftcut tag` has run, also `localTags` (what the local model sees in each frame) and `unusableStretches` (misfires, lost focus) and `notUpright` (stretches that seem to lie on their side or upside down), as hints |
| `save_clip_summary` | Saves one clip's summary; every sentence must be marked usable or not, and every scene must get one shot tag. A part left out because the picture is unusable (misfire, lost focus) is marked `badFootage`, so `decisions.md` lists it as bad footage, not as a retake |
| `get_plan_material` | Material for building the film: all summaries, the take ranking, long pauses, the pauses you marked (updates `takes.json`) |
| `look` | Four pictures of each stretch the director means to use, from its first frame to its last, up to 40 stretches at once. A long clip's contact sheet shows one frame in many seconds, so a hand over the lens or five seconds of sky can hide between two of them |
| `save_cut_plan` | Validates and writes `cut_plan.json`; `checkOnly` validates without writing. A kept piece is a list of sentences, or a start and end time that plays that stretch as shot, sentences and pauses included (for vlogs: keep the view around a line, or leave out a blurry stretch between two lines). It may start or end anywhere in noise the clip's summary left out, never inside a real line. Usable material the cut does not mention is listed as left out, and the answer names the best of it |
| (in `save_cut_plan`) `cutaways` | B-roll over a kept line: a shot (2–4 s) placed on the second video track (V2) from where the line's speech starts, or from `over.at` (seconds in the line's clip: the moment the thing is named; a long line can have several), picture only, so the line goes on being heard. Also a blue marker and a line under "Suggested cutaways" in `decisions.md`; move or delete it in your editor |
| (in `save_cut_plan`) `titles`, `subtitles` | Captions over kept lines: a place card (`place`), a word the line says (`emphasis`) or a short comment (`reaction`). They go into the FCPXML as titles you can retype, or you render the ones in `titles.json` yourself (see [Subtitles and titles](export.md#subtitles-and-titles)). `subtitles` holds only corrected text for lines whisper got wrong; every kept line is subtitled |
| (in `save_cut_plan`) `zooms`, `captionStyle`, `titleSounds` | For a lively, variety-show style cut, when you ask for one: pushes in on a moment, subtitles on the timeline with highlighted words, and your own sounds with the titles (see [Subtitles and titles](export.md#subtitles-and-titles)). |
| (in `save_cut_plan`) `teaser` on a keep | A teaser shot at the start (a start–end range): its own sound left out, the song of `music.json` (`siftcut music`) under the teaser, each cut moved to the nearest beat, each shot a slow push in or pull out in turn, dissolves between them and into the first line |
| (in `save_cut_plan`) `muted` on a keep | A shot without its own sound anywhere in the cut (a start–end range): B-roll between lines, a shop's sign and products. With `music.json`, its songs play in turn under the whole cut after the teaser, 15 dB lower; with two songs or more, the last one ends the cut (put an outro last). Only shots marked `teaser` are the teaser: muted shots after them are not. Where a picture-only stretch lasts 20 seconds or more the music comes up by itself |
| (in `save_cut_plan`) `ambient` on a muted or teaser keep | Its own sound stays, low under the music (10 LU below it, never raised): water, waves, birds, a market. Without it a muted shot is silent apart from the music. OTIO has no volume, so there this sound is left out |
| (in `save_cut_plan`) `clips` | For one episode of a series cut from one footage folder: the clips the episode is made from. Only these need a summary and are listed as left out; keeps and cutaways must use them. Leave it out for a single film |
| `get_cut` | The current cut, the same as you see in `siftcut review`: each line's key, `state`, reason, place in the rough cut, its takes (`takes`: each with its clip, sentences and score), the words cut out of it (`cutOut`), and shortened pauses |
| `edit_cut` | Changes only part of it: drop a line or bring one back, cut words out of a line or bring them back (Chinese only, between the phrases it was said in; see `review.md`), swap a take, move a line, set how long a pause stays, mark as checked, lay B-roll over a line or take it away. The changes apply in order, all or none. It doesn't re-cut the whole film, and the changes you made on the review page are kept |

Just tell the AI "move the third line to the start", "keep that pause a bit longer", "cut the bit about the price out of that line" or "use the second take for the opening". It will call `get_cut` first, then `edit_cut`.

### Montages

For a montage cut to music (after `siftcut tag` and `siftcut music`), the AI looks over the rules' cut and swaps weak shots:

| Tool | What it does |
|---|---|
| `make_montage` | The rules' montage (`siftcut montage`): the best usable shots on the beats. Replaces an existing cut_plan.json only when told to (backed up) |
| `get_montage` | Every shot in cut order with what the local model sees in it, and the whole cut as contact sheets, one tile per shot, 40 to a sheet. With `candidates: 1`, `2`, …, a sheet of the usable shots not in the cut: 24 a sheet, three pictures each, so the AI chooses by what it sees and not by a score. Shots too short for any place in the cut are left out; one with a `doubt` is a last resort, on the last sheets: nearly black, a swinging camera, or a picture that may lie on its side |
| `get_seams` | After `siftcut export`: every cut of the preview as pictures (one row each) and the cuts the plan marks (jump cut, a stretch used twice). The director looks, fixes with `edit_cut` / `replace_shots`, and asks for another export: at most three rounds. Says so when `cut_plan.json` changed after the export |
| `replace_shots` | Puts another shot in a slot. It lasts as long as the slot, so the cut stays on the beat. A dissolve the new shot has no footage for becomes a hard cut; in a vertical cut, the frame sits in the middle of the new shot. All changes apply, or none |
| `get_lessons` | After a film is finished: what the user changed (from `siftcut compare`), the rules agreed to so far, and those turned down |
| `save_lessons` | Saves rules for the next films of this kind, only ones the user agreed to; retires old ones. See [compare.md](compare.md#lessons) |

Tell the AI "look over the montage and replace anything weak". One contact sheet costs about as much as one clip's in the speech workflow, so a 10-minute montage (around 200 shots, 5 sheets) stays cheap.

- The tools only read the analysis results, and only write into the work folder: summaries, the report, `takes.json`, the cut (and `cut_plan.backup.json` when one is replaced), a series plan with its episode folders of links (`series/`), and the lessons you agree to (`lessons.json`, in `SIFTCUT_HOME`). **They don't touch the original footage, don't delete files, and don't run export.**
- **An existing `cut_plan.json` is not replaced by default.** The AI must get your agreement first before it replaces it with `replace`. This relies on the AI following the rule: the program can't confirm that you agreed, so watch your client's tool confirmation prompts. The old one is saved as `cut_plan.backup.json`; only the previous one is kept.
- **Your marked pauses win**: for the same pause, your mark is what counts, and it is kept when the AI rewrites the cut. The AI's marks carry `by: "director"` and are replaced on every save.
- After a clip is transcribed again, summaries whose sentences or times changed are out of date, and that clip has to be looked at again.
- If there is any problem, nothing is written, and the AI is told what to fix. Missing sentences, cuts inside words, and playing half a sentence are all blocked. The one exception: a start–end range may end (or start) in a pause inside a sentence, which leaves out the words after it (trailing chatter, a long search through a rack).

## Privacy

Your original footage is never sent anywhere. Transcript text, contact sheet thumbnails, file names, recording times and the preset are sent to the AI client you use, and handled by its provider. SiftCut gives the client only the *path* of each clip's small review copy (540p); a client that can watch video (Gemini CLI, for example) may open it and send it to its provider, to check focus, blur and misfires. Claude Code does not open video.

## Known limits

- What is said it knows only from the transcript: if the transcript is wrong, it may choose wrong, and anything it is unsure about is marked for review. The picture it sees as stills (contact sheets, `look`, `get_seams`), not as moving video, unless the client can watch the review copies.
- Clips with no speech can be picked from the contact sheets, but this has not been tested on real vlog or event footage yet.
- Speed and usage have not been measured with 50–150 clips yet.
