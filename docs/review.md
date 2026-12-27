# Review: go through the rough cut line by line in your browser

```bash
siftcut review <footage folder>      # --port <n> for another port (default 4600; 0 picks a free one), --no-open to leave the browser closed
```

This opens a web page on your own computer (`http://127.0.0.1:4600/`; only your machine can reach it, and it does not go online). Before it opens for the first time, it makes a small H.264 review copy (540p) of each clip, because browsers cannot play most camera originals (HLG, ProRes, a lot of HEVC). The copies go in `review/` in the analysis folder and are reused next time. On an Apple-silicon MacBook Pro, 74 clips of 4K Pocket 3 footage took about 11 minutes and 221 MB; you can delete `review/` whenever you like, and it is made again the next time the page opens. Nothing is written to the footage folder. HDR and Log footage gets the same colour conversion as the preview when the copy is made, so it looks normal.

## What you can do

- **Every sentence is in the list**, in rough-cut order. Sentences that were left out are shown struck through, with their reason and category, after the line recorded before them. Click **Keep** to bring one back.
- **Sentences to check** have a red wavy underline. **Next to check** (N) jumps to them one by one. When one is fine, click **OK**.
- **A line recorded several times**: select it, and every take is listed below with its score and the reason for its ranking. **Play** to listen, **Use** to switch to that take. The take you replaced stays in the list, so you can switch back at any time.
- **Play cut** (Space) plays from the selected sentence, only the kept parts, just like the exported timeline (pauses already shortened). **Play line** (P) plays only that sentence.
- Clips with no speech (B-roll) list the shot tags the AI director gave them, for example "0:04–0:09 long · harbour · boats come in". Use them when picking B-roll.
- Select a clip with no speech to see its **contact sheet**; click a frame to play from that moment.
- The black and red bar under the video is the whole rough cut (black = kept, red = to check). Click it to jump to that sentence.
- **Keys**, also listed on the page: ↑ / ↓ go from line to line (only the lines the two filter boxes show), D keeps a line or leaves it out, O marks a line to check as OK, T goes through all the takes of a line in turn, N jumps to the next line to check.
- **Move a line** with its ↑ / ↓ buttons (or Shift+↑ / Shift+↓).
- **Long pauses** show under the line they follow, as recorded and as kept: **Shorter**, **Longer** or **Keep all**. Your choice is saved as a marked pause, so planning again keeps it.
- **Cut words out of a line** (Chinese only): select it, and the phrases it was said in are listed as buttons. Click one to cut it out, again to bring it back. The cut goes where the voice dips between two phrases, so words stay whole; on a real Mandarin vlog that held at 24 of 24 places, heard again by whisper. It is a cut in running speech, so play the line and listen. The words go out of the subtitles too, and onto the rejects timeline. A caption or B-roll that was to appear on the words you cut goes with them (Undo brings it back). English lines have no such buttons: whisper's times for single English words were wrong too often (right at 5 of 30 places).
- **Undo** (⌘Z) undoes one step at a time. **Export timelines** does what `siftcut export --no-preview` does, with the default options: the DaVinci Resolve, Final Cut and Premiere timelines, the rejects, the marker EDLs, `decisions.md`, `preflight.json`, and subtitles, titles and chapters where the cut has them; on a Mac with Resolve, the import script too. It does not re-render `preview.mp4` (the review page is the preview), and `--taiwan`, `--fps`, `--format` and `--plan` are only on the command line. Afterwards the page says how it went: `Wrote N files … Preflight: pass.`, or `This is a draft: N gaps still open, the first: …` with where they are listed (`preflight.json`, and "Preflight" in `decisions.md`).

## Where changes are saved

Every change first goes through the plan's validator (the one `plan --check` uses, except that it does not ask for a line's other takes to be listed and runs no preflight; marking a line **OK** is not validated), then is written to `cut_plan.json` at once. There is no need to save, and closing the page loses nothing. Running `plan` again later will not overwrite it (unless you add `--force`, which makes a backup first, and brings back words you cut out of lines). A change touches only the place it is made in: pauses elsewhere stay as they are, also in a plan made by an earlier version or edited by hand. If the cut plan is changed somewhere else (for example the AI director makes a new version), the page refreshes when you come back to it.

## Not there yet

- Dragging cuts: cuts are placed on pauses, or on the dip between two phrases, automatically; there is no manual fine-tuning.
- Played and edited in a real browser on one real project (a 10-minute episode: 225 lines, 74 clips). Its sound has not been checked. At phone width (390 px) the layout was checked in headless Chrome, not on a real phone or by touch. On a long project, making the review copies the first time takes a few minutes.
