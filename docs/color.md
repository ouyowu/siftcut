# One-click colour (log conversion + look)

Turns log footage (grey, washed-out images) back into normal colour, then adds a look on top, such as a Hollywood film look. SiftCut makes one `.cube` LUT per camera format. You apply it in DaVinci Resolve. **Your original files are never changed.**

## Workflow

```bash
siftcut scan <footage-folder>
siftcut color detect <footage-folder> --look cinematic
siftcut color apply  <footage-folder>
```

- `detect`: works out, clip by clip, which log format each clip was shot in, and writes the result to `color.json`.
- `apply`: makes one LUT for each "camera format + look" combination, in `color/luts/`. It also makes a before|after preview for each clip, in `color/preview/` (original on the left, graded on the right).
- In DaVinci Resolve: copy the LUTs into the LUT folder (Project Settings → Color Management → Open LUT Folder → Update Lists). On the Color page, select the clips, right-click → LUT → pick it.

## Balancing the whole film

```bash
siftcut color balance <footage-folder>      # after `color detect`; best after the cut (plan or montage)
```

Shots from different cameras, times of day and settings don't match. `balance` measures each shot the cut uses (three small frames, after its log / HDR conversion, in linear light) and brings it part of the way towards the **film's** median, not towards neutral, so the film keeps its overall warmth:

- **Colour:** the gray-world average of near-grey pixels (as OpenCV's GrayworldWB), as red/green and blue/green; corrected 70 % of the way, at most 30 % per channel. A shot with too little near grey is left alone.
- **Exposure:** the median brightness, corrected only halfway and by at most ⅔ stop, because a sunny beach is meant to stay brighter than a café.
- **Night shots are never brightened, sunsets keep their colour** (from `siftcut tag`).

The result is `balance.json`. The preview and the review page use it automatically. For your editor it writes one LUT per shot (conversion + balance + the chosen look) into `color/luts/balanced/`. Review copies made before a balance are not remade; delete the `review/` folder to see the balance there.

If you grade yourself and would rather not use baked LUTs, `siftcut export` also writes the balance as ASC CDL: `color-balance.ccc` (one correction per clip, named after its file; most grading tools and OpenColorIO read it) and `color-balance.edl` (the cut as an EDL with `*ASC_SOP` on each event, for importing onto the timeline's clips in DaVinci Resolve). It is only a slope per channel (gain^(1/2.4) on Rec.709 values), so it goes on a node **after** the log / HDR conversion and before your look. Both files are checked with OpenColorIO and OpenTimelineIO's EDL reader; importing them into Resolve is not tested yet.

Not yet: checking the result on real footage, especially DJI HLG.

## How SiftCut decides which log format a clip uses

From most to least reliable:

1. **What you specify**: `--clip "C0001.MP4=sony-slog3-sgamut3cine"` (one clip)
2. **What the file states**: Sony writes the gamma and gamut into the file and into the `C0001M01.XML` next to it. HLG and HDR10 are flagged in the video stream's metadata.
3. **A rule per camera model**: `--camera "ILCE-7SM3=sony-slog3-sgamut3cine"`. All clips from that camera are treated this way.
4. **What the image looks like**: an image that is grey, with no true black or white and weak colours, is marked "looks like log", if more than half of the camera's clips look that way (a few flat clips among ordinary ones are taken as flat scenes). **This is only a hint. It never decides which log format a clip is.** It asks you to specify one.

Rules are saved in `color.json`, so you don't need to type them again next time. DJI, Canon, Panasonic and other cameras usually don't state the log format in the file. Specify it once per camera model.

## Supported formats

```bash
siftcut color profiles
```

| Brand | Format | Method |
|---|---|---|
| Sony | S-Log3 / S-Gamut3.Cine, S-Log3 / S-Gamut3 | Formula |
| Sony | S-Log2 | Needs official LUT |
| Panasonic | V-Log / V-Gamut | Formula |
| Canon | Canon Log 3 / Cinema Gamut | Formula |
| Canon | Canon Log 2 | Needs official LUT |
| Fujifilm | F-Log, F-Log2 | Formula |
| Nikon | N-Log | Formula |
| Apple | Apple Log (iPhone 15 Pro and later) | Formula |
| DJI | D-Log, D-Log 2 | Formula; recognised by itself on the Osmo Pocket 4P (below) |
| DJI | D-Log M | Recognised by itself on some cameras (below); needs official LUT |
| ARRI | LogC3 (EI 800), LogC4 | Formula |
| RED | Log3G10 / REDWideGamutRGB | Formula |
| Blackmagic | Film Gen 5 | Formula |
| GoPro, Insta360 | Protune / I-Log | Needs official LUT |
| Generic | HLG camera originals, graded HLG, HDR10 / PQ | Formula |

- **Formula**: converted with the maths the manufacturer has published. No third-party LUT is involved.
- **Needs official LUT**: the manufacturer has not published a formula (for example DJI D-Log M). Download the official log-to-Rec.709 LUT from the manufacturer's website, then tell SiftCut where it is with `--official-lut "dji-dlog-m=downloaded-file.cube"`. SiftCut applies the official LUT first, then your chosen look.
  DJI files say Rec.709 in their colour tags even when shot in D-Log M; the colour mode is in DJI's own data track. SiftCut reads it for the Osmo Pocket 3, Osmo Nano, Osmo 360 and Osmo Action 6: normal, HLG or D-Log M, with nothing to set. Checked on 323 clips shot in normal colour with a Pocket 3 and a Nano; D-Log M's number comes from other projects' published findings and has not been checked on a D-Log M clip of our own. The Osmo Pocket 4P names its mode in a file tag, read the same way: D-Log (31 clips of our own) and HLG; D-Log 2 is built in but has not been checked on a clip. Next to DJI's own Pocket 4P D-Log LUT the built-in conversion looks the same, a little lighter in shadows and highlights. For other cameras, when a camera's clips look like log, `export` warns once per camera and leaves them as recorded until you say which format it is, e.g. `siftcut color detect <folder> --camera "DJI Mini4Pro=dji-dlog-m" --official-lut "dji-dlog-m=<DJI's LUT>.cube"`.

## Looks

```bash
siftcut color looks
```

| id | Name | Effect |
|---|---|---|
| `none` | No look | Accurate conversion only |
| `cinematic` | Cinematic (teal & orange) | Film-style contrast, teal shadows, warm highlights and skin tones, slightly lifted blacks |
| `warm-film` | Warm film | Soft contrast, warm colours, faded blacks |
| `clean` | Clean & bright | Slightly more contrast and saturation |
| `vivid-travel` | Vivid travel | Rich colour, good for landscapes |
| `moody-cool` | Moody cool | Cool, low saturation, deeper shadows |
| `bleach-bypass` | Bleach bypass | Low saturation, high contrast |

The looks are deliberately restrained. They are a starting point for a colourist, not a finished grade.

## Accuracy (the honest version)

- Checked against colour-science 0.4.7 (the most widely used open-source colour science library): all 14 curves and 11 gamut matrices match (curves within one part per million; the DJI D-Gamut and Blackmagic Wide Gamut matrices differ by 0.02%, from the decimal places in the manufacturers' published matrices). It also confirms that each curve uses the right convention, "code value" or "IRE". See `packages/core/test/color-reference.test.ts`.
- Curves and gamuts follow the manufacturers' white papers. The tests check that 18% grey lands where the manufacturer says it does (S-Log3, V-Log, LogC3, F-Log, F-Log2 and Log3G10 all match), that encoding and decoding invert each other, that the curves are continuous where their pieces join, and that each gamut's white point maps to white.
- End-to-end test on synthetic S-Log3 footage: a normal image was encoded to S-Log3, saved as H.264, then converted back with SiftCut's LUT. The average difference from the original image is under 6/255. The ungraded log image differs by more than 15/255.
- **There is no single "correct" log-to-Rec.709 conversion.** Every manufacturer's official LUT has its own tone curve. For log footage SiftCut uses one film-style highlight roll-off for everything and puts 18% grey at 42% (for HLG / HDR10 see the next section). So SiftCut's result will be close to the official LUT, but not identical. You can measure the difference with:
  ```bash
  siftcut color lut --profile sony-slog3-sgamut3cine -o siftcut.cube
  siftcut color compare siftcut.cube sony-official.cube
  ```
- The only real footage it has been checked on is HLG from a DJI Pocket (compared with a finished film and Apple VideoToolbox; not yet compared with DaVinci Resolve). Log footage has not been verified on a real camera yet. The first thing to do: run `color apply` on your own footage, look at the before|after previews, then compare with the official LUT.
- "Looks like log" was reset on 2026-12-25: the old rule marked 383 of 424 clips that hold ordinary black or were shot in normal colour (DJI, iPhone). Now one spot darker than any published log curve can record, or one strong colour, rules log out. Of those 424 clips 36 are still marked on their own (35 of them from one camera model), and none once each camera's clips are looked at together; of 43 of them converted to S-Log3, LogC3, C-Log3 and D-Log, 42 or 43 are still found. Real log footage has not been tested, nor D-Log M, whose formula is not published. A camera used for both log and normal colour, log in half its clips or fewer, gets no hint: name those clips with `--clip`. Run `siftcut color detect` again on projects made before.

## HLG / HDR10 conversion (separate from log)

HLG and PQ don't go through the log curves. The code is in `packages/core/src/color/hdr.ts`:

| Format id | Used for | Method |
|---|---|---|
| `hlg` (detected default) | HLG camera originals | Scene light |
| `hlg-graded` | Graded HLG | BT.2446-1 Method A |
| `pq` | HDR10 / PQ | BT.2446-1 Method A |

The file doesn't say whether HLG has been graded, so you have to specify it: `--clip "final.mov=hlg-graded"` (a `--camera` rule does not do it: what the file itself says, HLG, is read before camera rules). When `scan` measures exposure, HLG is always treated as camera originals.

**Scene light**: inverse HLG OETF to get scene light, convert to 709, then apply the BT.709 OETF. The gain is taken from the example in BT.2408-9 section 5.1.4.1 (75% HLG = 100% SDR). The highlight knee uses the spline from Annex 5. It is computed on the largest of the three channels, and all three channels are then scaled by the same ratio (Annex 5's maxRGB), so highlights are less likely to shift colour.

Two things to be clear about:
- BT.2408's scene light is meant for **matching SDR cameras**. For general SDR output it prefers display light. We chose scene light because of how it compared with a finished film, not because the standard recommends it.
- BT.2408 does not specify a knee for scene light. The Annex 5 spline was written for PQ signals; using it on SDR signals is our own choice. CCTV's parameters (Annex 8, 75% → 90%) were also tried and were further from the finished film.

**Method A**: first converts back to display light (HLG includes the OOTF), then compresses to SDR with the report's Tables 2 and 3. It keeps more highlight detail, but the midtones are darker (50% HLG becomes 42.5%; with scene light it is 55.4%). The report says it is mainly meant for graded content.

### Why scene light is the default

> **Calibrated on one film and one camera only (one finished event film, shot on a DJI Osmo Pocket). Verify again with other footage.**
> The parameters were chosen on these 46 shots and then scored on the same shots. No shots were held out from the choice, so there is a risk of overfitting.

Compared with the finished film: one moment without subtitles from each of 46 shots. For each shot, the frame with the best edge match within 2 frames either side was used; every match is above 0.9 (26 of them were 1–2 frames away from the position worked out from the timeline). The table shows mean errors; smaller is closer. Brightness is on a 0–255 scale:

| | Overall brightness | Midtones | Highlight brightness | Hue | ΔE ITP | Closest shots |
|---|---|---|---|---|---|---|
| First conversion (per-channel film curve) | 6.5 | 5.1 | 8.2 | 3.8° | 16.7 | 0 |
| Method A | 31.5 | 30.1 | 24.3 | 1.8° | 36.4 | 0 |
| Scene light, 75→90%, per-channel knee | 14.7 | 14.5 | 10.9 | 2.6° | 19.3 | 0 |
| Scene light, 75→90%, maxRGB | 17.6 | 17.2 | 9.9 | 1.8° | 19.1 | 3 |
| Scene light, 75→100%, per-channel knee | 7.3 | 5.3 | 15.2 | 3.1° | 15.3 | 15 |
| **Scene light, 75→100%, maxRGB (chosen)** | 10.8 | 9.8 | 8.9 | 1.8° | **13.0** | **28** |

- Looking at only 3 frames would pick the per-channel knee; across 46 shots, maxRGB is closest on 28. The numbers in commit `ecd71e3` were not frame-aligned (only 20 of 46 matched). This table is the one that counts; the choice did not change.
- **It is still about 10 darker overall than the finished film.** The exposure set clip by clip in the finished film explains the differences between shots (correlation with the brightness difference: −0.81), but not the overall darkness: from the trend line, at a film exposure of 0, scene light is still 10.9 darker. The rest of the gap may come from adjustments applied to the whole film (contrast +6, highlights −35, shadows +6, etc.) and the editing software's own HLG conversion. These have not been separated and verified.
- **Whose taste the finished film's settings represent has not been confirmed.** Contrast, highlights, saturation and so on are the same on all 48 clips. Only exposure differs, and it is almost entirely set by image brightness (correlation −0.998).
- The finished film's highlights are fairly flat to begin with. "Closer to the finished film" does not mean "most highlight detail".

After changing the conversion, rerun the command below (the parameter sets that were not chosen are saved as LUTs in `<dir>/luts/` and are compared too):

```bash
npx tsx scripts/hdr-compare-film.ts --project <concat.json> --film <finished-film> --out <dir>
```

### Checks and limits

- `color-reference.test.ts` checks point by point against colour-science's HLG, PQ and BT.709 curves, plus Method A and the knee written separately from the report (`scripts/reference/hdr_to_sdr_refs.py`). The constants of Method A's luminance curve were also checked against libplacebo's `bt2446a` source (LGPL; no code was taken from it).
- AndreGuo/MATLAB_utils's Method A was not copied: it leaves out the OOTF for HLG. The BBC LUTs need a licence; we don't have one, so they have not been compared. Method C's highlights reach 109%, which gets clipped in a 0–100% LUT.
- BT.2020 → 709 is a matrix plus clipping. With scene light, very bright, highly saturated colours are more likely to have one channel near the top (9.6% of pixels in the 0135 frame; 4.6% with Method A). PQ above 1000 nits is clipped.
- **The left side of the before|after preview is the unconverted HDR signal, so its colours are wrong to begin with.** Don't use it to judge whether the conversion shifts colour.

Comparison with other conversions and the finished film (parameters at the top of the script; DaVinci Resolve results placed in `resolve-out/` are measured too):

```bash
npx tsx scripts/hdr-compare.ts --out <dir> --frame name=<clip>@<seconds>
```

## What it doesn't do

- It doesn't re-encode your original files. It only makes LUTs and preview images.
- No automatic grading beyond `siftcut color balance` (above), which moves each shot's exposure and white balance part of the way towards the film's own median.
- FCPXML can't attach a LUT to a clip in DaVinci Resolve. On a Mac, `siftcut export` adds a script to Resolve's Scripts menu that puts the same LUTs on as in the preview, the look included; see [export.md](export.md). The look on such clips has not been tried in Resolve itself yet.
