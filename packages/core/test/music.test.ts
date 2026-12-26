import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BEAT_FPS, BEAT_RATE, logMel, trackBeats } from "../src/music/beats.ts";
import { analyzeMusic, audibleEnd, beatEnergy, loudness, readPlaylist, setMusic, tempoOf } from "../src/music/index.ts";

// From scripts/reference/librosa_beats.py, committed, so this needs no Python.
const ref = JSON.parse(readFileSync(join(import.meta.dirname, "data", "librosa-beats-reference.json"), "utf8")) as {
  generator: string;
  logMel: number[][];
  track: Record<string, { activation: number[]; bpm: number; frames: number[] }>;
};

describe(`beat tracking matches ${ref.generator}`, () => {
  it("makes the network's input (log mel spectrogram) as librosa does", () => {
    const n = Math.floor(0.4 * BEAT_RATE);
    const y = Float32Array.from({ length: n }, (_, i) => { const t = i / BEAT_RATE; return 0.5 * Math.sin(2 * Math.PI * (200 * t + 4750 * t * t)) + 0.2 * Math.sin(2 * Math.PI * 3000 * t); });
    const mel = logMel(y);
    expect(mel.length).toBe(ref.logMel.length);
    let worst = 0;
    for (const [t, row] of ref.logMel.entries()) for (const [m, want] of row.entries()) worst = Math.max(worst, Math.abs(mel[t]![m]! - want));
    expect(worst).toBeLessThan(1e-3);
  });

  it.each(Object.keys(ref.track))("tracks the same beats and tempo (%s)", (name) => {
    const c = ref.track[name]!;
    const r = trackBeats(Float64Array.from(c.activation));
    expect(r.bpm).toBeCloseTo(c.bpm, 6);
    expect(r.times.map((t) => Math.round(t * BEAT_FPS))).toEqual(c.frames);
  });
});

describe("beat energy", () => {
  it("is each beat's loudness, scaled between the song's quietest and loudest beats", () => {
    const db = Float32Array.from({ length: 200 }, (_, w) => (w < 100 ? -30 : -10)); // 10 s, louder from 5 s
    const beats = Array.from({ length: 20 }, (_, i) => i * 0.5);
    const e = beatEnergy(beats, db, 10);
    expect(e.slice(0, 10).every((x) => x === 0)).toBe(true);
    expect(e.slice(10).every((x) => x === 1)).toBe(true);
    expect(loudness(new Float32Array(44100).fill(0.5))[0]).toBeCloseTo(-6.02, 1);
  });
});

describe("audibleEnd", () => {
  it("ends a beat after the last beat still heard, not in the fade-out and silence after it", () => {
    const beats = Array.from({ length: 100 }, (_, i) => ({ time: i * 0.5, energy: i < 80 ? 0.6 : 0.05 }));
    expect(audibleEnd({ durationSec: 60, beats })).toBe(40);
    expect(audibleEnd({ durationSec: 39.7, beats })).toBe(39.7);
    expect(audibleEnd({ durationSec: 60, beats: beats.slice(0, 1) })).toBe(60);
  });
});

describe("analyzeMusic", () => {
  let dir: string;
  let song: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-music-"));
    song = join(dir, "drums120.m4a");
    // 30 s at 120 BPM, a rock beat: kick on 1 and 3, snare on 2 and 4, closed hi-hat on every eighth, a chord; 12 dB
    // louder from 16 s. (A beat of only a soft kick and loud white-noise hats between was tracked on the hats.)
    const step = (steps: number[]) => steps.map((k) => `eq(floor(mod(t,2)/0.25),${k})`).join("+");
    execFileSync("ffmpeg", ["-v", "error", "-y",
      "-f", "lavfi", "-i", `aevalsrc='0.9*sin(2*PI*(45+150*exp(-30*mod(t,0.25)))*mod(t,0.25))*exp(-10*mod(t,0.25))*(${step([0, 4])})':s=44100:d=30`,
      "-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.5:seed=3:sample_rate=44100:duration=30",
      "-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.3:seed=4:sample_rate=44100:duration=30",
      "-f", "lavfi", "-i", "aevalsrc='0.12*(sin(2*PI*196*t)+sin(2*PI*247*t)+sin(2*PI*294*t))+0.1*sin(2*PI*98*t)':s=44100:d=30",
      "-filter_complex", `[1]volume='exp(-18*mod(t,0.25))*(${step([2, 6])})':eval=frame,lowpass=5000[sn];[2]highpass=6000,volume='exp(-60*mod(t,0.25))':eval=frame[hh];[0][sn][hh][3]amix=inputs=4:normalize=0,volume='if(gte(t,16),1,0.25)':eval=frame[a]`,
      "-map", "[a]", "-ac", "2", "-c:a", "aac", song]);
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  // With the beat model (scripts/test/global-setup.ts downloads it). Separate checks, so a tempo that is off still shows
  // whether the beats (what cuts use) are right.
  let m: Awaited<ReturnType<typeof analyzeMusic>>;
  beforeAll(async () => {
    m = await analyzeMusic(song, { tmpDir: dir });
  }, 60_000);

  it("keeps several songs in playing order in music.json; a single song written before playlists still reads", async () => {
    const manifestPath = join(dir, "manifest.json"); // music.json goes next to it
    const { songs, path } = await setMusic(manifestPath, [song, song]);
    expect(songs.map((x) => x.file)).toEqual([song, song]);
    expect((await readPlaylist(path)).length).toBe(2);
    await writeFile(path, JSON.stringify(songs[0]));
    expect((await readPlaylist(path)).map((x) => x.bpm)).toEqual([songs[0]!.bpm]);
    await rm(path);
  }, 60_000);

  it("protects a file linked as music.json", async () => {
    const path = join(dir, "music.json"), original = join(dir, "original");
    await writeFile(original, "only copy");
    await symlink(original, path);
    try {
      await expect(setMusic(join(dir, "manifest.json"), song)).rejects.toThrow(/linked/);
      expect(readFileSync(original, "utf8")).toBe("only copy");
    } finally {
      await rm(path);
      await rm(original);
    }
  });

  it("finds the tempo", () => {
    expect(m.bpm).toBeCloseTo(120, 0);
  });

  it("reads the tempo from the beats, not the tracker's own estimate", () => {
    // Beats every 0.5 s (one a little off) are 120 BPM, whatever the estimate said; 128 BPM on 20 ms frames too.
    expect(tempoOf([0.5, 1.0, 1.5, 2.01, 2.5, 3.0], 118.27)).toBeCloseTo(120, 6);
    expect(tempoOf(Array.from({ length: 64 }, (_, i) => Math.round((i * 60) / 128 / 0.02) * 0.02), 125)).toBeCloseTo(128, 0);
    expect(tempoOf([0.5, 1.0], 118.27)).toBe(118.27);
  });

  it("finds every beat, within a frame at 30 fps, and where the song gets loud; leaves nothing behind", async () => {
    expect(m.durationSec).toBeCloseTo(30, 0);
    const later = m.beats.filter((b) => b.time > 1 && b.time < 29);
    expect(later.length).toBe(56);
    // Beat This! places beats 15–30 ms after the drum hits (20 ms frames; on four generated beats, rock to EDM).
    const errors = later.map((b) => Math.abs(b.time - Math.round(b.time * 2) / 2)).sort((a, b) => a - b);
    // Printed for comparing machines.
    console.log(`bpm ${m.bpm}, ${later.length} beats, error median ${(errors[errors.length >> 1]! * 1000).toFixed(0)} ms, max ${(errors.at(-1)! * 1000).toFixed(0)} ms`);
    expect(errors[errors.length >> 1]).toBeLessThan(0.033);
    expect(errors.at(-1)).toBeLessThan(0.05);
    const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
    expect(mean(later.filter((b) => b.time < 15).map((b) => b.energy))).toBeLessThan(0.3);
    expect(mean(later.filter((b) => b.time > 17).map((b) => b.energy))).toBeGreaterThan(0.7);
    expect(await readdir(dir)).toEqual(["drums120.m4a"]);
  }, 60_000);
});
