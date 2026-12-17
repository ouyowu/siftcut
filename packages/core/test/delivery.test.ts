import { describe, expect, it } from "vitest";
import { beatOffsets, deliverySection, offBeatMs } from "../src/export/delivery.ts";
import type { Piece, Timeline } from "../src/export/timeline.ts";
import { clock } from "../src/export/review.ts";

// 30 fps; a song from its 10th second, beats every 0.5 s of the song.
const piece = (offset: bigint) => ({ offset }) as Piece;
const beats = Array.from({ length: 60 }, (_, i) => i * 0.5);
const timeline = (offsets: bigint[], music: Timeline["music"]): Timeline =>
  ({ fps: { num: 30n, den: 1n }, duration: 300n, pieces: offsets.map(piece), music }) as unknown as Timeline;
const song = { path: "/s.mp3", at: 0n, start: 300n, duration: 300n, available: 900n, channels: 2, sampleRate: 48000, gainDb: 0 };

describe("delivery check", () => {
  it("measures each cut meant for the beat against the song's nearest beat", () => {
    // Cuts at 1 s (on a beat), 2.1 s (100 ms after one) and 3 s.
    const t = timeline([0n, 30n, 63n, 90n], [song]);
    const plan = { kind: "montage", music: [{ file: "/s.mp3", durationSec: 30, bpm: 120, start: 10, at: 0 }] };
    const found = beatOffsets(t, plan, () => beats);
    expect(found).toEqual([{ cut: 1, at: 1, offsetMs: 0 }, { cut: 2, at: 2.1, offsetMs: 100 }, { cut: 3, at: 3, offsetMs: 0 }]);
    expect(offBeatMs(t)).toBe(34);
    const text = deliverySection(t, found, { integrated: -15.2, truePeak: -0.4, range: 6 }, clock).join("\n");
    expect(text).toContain("Cuts on the beat: 3, 0 ms from the beat (median), at most 100 ms");
    expect(text).toMatch(/\| 2 \| 0:02\.1 \| \+100 ms \|/);
    expect(text).toContain("-15.2 LUFS, loudness range 6.0 LU, true peak -0.4 dBTP: over -1 dBTP");
  });

  it("leaves out a talking cut's bed, where a song begins, and songs without beats", () => {
    const bed = { ...song, at: 60n, duration: 240n };
    const t = timeline([0n, 30n, 60n, 90n], [{ ...song, duration: 60n }, bed]);
    const plan = { music: [{ file: "/s.mp3", durationSec: 30, bpm: 120, start: 10, at: 0, length: 2 }, { file: "/s.mp3", durationSec: 30, bpm: 120, start: 0, at: 2, gainDb: -15 }] };
    // The teaser's cut at 1 s counts; 2 s is where the bed begins; 3 s is under the bed.
    expect(beatOffsets(t, plan, () => beats).map((b) => b.cut)).toEqual([1]);
    expect(beatOffsets(t, plan, () => undefined)).toEqual([]);
    expect(deliverySection(t, [], null, clock)).toEqual([]);
  });
});

it("carries a minute that is only full after rounding", () => {
  expect([59.98, 60, 0, 119.94, 125.3].map(clock)).toEqual(["1:00.0", "1:00.0", "0:00.0", "1:59.9", "2:05.3"]);
});
