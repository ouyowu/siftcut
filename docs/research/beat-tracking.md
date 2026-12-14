# Beat tracking without essentia.js (2026-12-08)

essentia.js (AGPL-3.0) was SiftCut's only AGPL dependency. The plan was to port librosa's
beat tracker (ISC) and switch only if it was no less accurate. It was less accurate on its own; Beat This! in front of it
is more accurate. That is what `packages/core/src/music/beats.ts` now does.

## Test set

GTZAN-Rhythm on Hugging Face (`DynamicSuperb/MARBLEBeatTracking_GTZAN-Rhythm`): 200 GTZAN clips of 30 s, ten genres,
each with the number of annotated beats and downbeats (the published copy has counts, not times). Beat This! was not
trained on GTZAN (its authors keep it for testing). Measure: the number of beats found against the annotation.
"Right" is within 10 %; "double" / "half" are 1.8–2.2× / 0.45–0.55×; "other" is anything else (a 3:2 or 4:3 tempo,
or beats missing). Counts say nothing about phase; see the generated beats below for that.

| Method | Right | Double | Half | Other | Beats from start to end of the clip |
|---|---|---|---|---|---|
| essentia.js RhythmExtractor2013, multifeature (before) | 148 | 27 | 15 | 10 | 200 |
| librosa `beat_track` (port; identical to librosa 1.0.1 on all 200) | 117 | 19 | 16 | 48 | 161 |
| the same, `trim=False` | 136 | 24 | 19 | 21 | 200 |
| Beat This! final0 (190 MB), its own peak picking | 158 | 14 | 10 | 18 | 197 |
| Beat This! small0 (10 MB), its own peak picking | 154 | 12 | 12 | 22 | 197 |
| **Beat This! small0 + the librosa tracker (`trim=False`), now** | **165** | **8** | **20** | **7** | **200** |

With Beat This!'s own peak picking, beats go missing where the network is unsure (the "other" rows); the tracker keeps
one tempo through them. Against Beat This! final0's beats, the new method agrees with F = 0.989 (median, 70 ms window),
essentia with 0.990, librosa alone with 0.881.

Speed on the cloud container: 4 min of music in about 9 s (spectrogram 1.3 s, network 5.6 s, tracker 1.1 s);
essentia.js took about 2 s per 30 s clip.

## Generated beats (phase and timing)

Four drum patterns made with ffmpeg (40 s each, stereo AAC; beat times known exactly). Error = distance to the nearest
true beat, between 3 s and 37 s.

| Pattern | New: tempo, median / max error | essentia.js |
|---|---|---|
| rock 100 BPM (kick 1 + 3, snare 2 + 4, closed hats on eighths) | 100, 20 / 40 ms | 100.0, 14 / 27 ms |
| pop 92 BPM (kick 1, 2-and, 3) | 90.9*, 15 / 32 ms | 92.0, 14 / 25 ms |
| house 124 BPM (four on the floor, open hats on the off-beats) | 125*, 32 / 44 ms | 123.6, 16 / 28 ms |
| EDM 128 BPM (the same, longer open hats) | 130.4*, 15 / 32 ms | 128.1, 9 / 22 ms |

\* read from the median beat gap (20 ms steps), before `tempoOf` changed to the mean gap: now rock 100.6, pop 92.0,
house 124.6, EDM 128.0.

Every beat was on the beat, not the off-beat. The new beats are consistently **15–30 ms late** (20 ms frames; the
network places a beat a little after the hit, which may be how its training annotations sit). That is under a frame at
30 fps; no constant is subtracted, because nothing here says what the right constant would be for real music.

One generated track went wrong: a soft sine kick with loud white-noise hats exactly between the kicks (the old unit
test's track). Beat This! took the hats as the beats (every beat 220–240 ms off); essentia took the kicks. Real
off-beat hats (house, EDM above) were fine. The unit test now uses the rock pattern.

## Not verified

- Phase on real music against annotated beat times: no copy with times was reachable (Harmonix audio is 8.5 GB and in
  Beat This!'s training data).
- Songs with tempo changes, rubato, or no drums (piano, acoustic guitar).
- The Mac (onnxruntime-node's native build for Apple silicon).

## Sources

- Beat This! (Foscarin, Schlüter, Widmer, ISMIR 2024), code MIT, JKU Linz. small0 as ONNX:
  `jenila-ai/beat-this-small0-onnx` on Hugging Face (MIT, copyright JKU Linz), pinned by revision and SHA-256. Front end
  checked against torchaudio's filterbank shipped with `musetric/beat-this-onnx` (within 1.2e-5).
- librosa 1.0.1 `beat.beat_track`, `feature.tempo` (ISC); port checked by `scripts/reference/librosa_beats.py`.
- Not used: madmom (its models are CC BY-NC-SA), BeatNet (its own licence), music-tempo / web-audio-beat-detector
  (tempo only, or BeatRoot from 2001; not measured).
