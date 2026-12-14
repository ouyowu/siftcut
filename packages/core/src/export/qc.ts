import { join } from "node:path";
import type { Manifest } from "../manifest/schema.ts";
import { framesToSeconds, toNumber } from "../time/rational.ts";
import { energyEnvelope, type EnergyEnvelope } from "../transcribe/align.ts";
import { readWavMono16 } from "../transcribe/wav.ts";
import type { Timeline } from "./timeline.ts";

/**
 * Pre-export check of every cut, on the timeline as exported (after rounding to whole frames), against the clip's
 * audio — not the transcript. Uses the same speech detection as the cut points were chosen with (align.ts).
 * It only reports: nothing is changed or refused.
 */

export interface CutCheck {
  /** Seconds into the cut. */
  at: number;
  clipId: string;
  /** "in": the piece starts here; "out": it ends here. */
  side: "in" | "out";
  /** Silence between the cut and the nearest speech on the kept side; 0 when the cut is in sound. */
  marginSec: number;
  /** Length of the audio fade at this cut. */
  fadeSec: number;
  /** cuts_sound: speech-level sound right at the cut (a word or breath is cut). tight: less silence than the fade. */
  problem: "cuts_sound" | "tight" | null;
  /** The clip's background is too loud to tell speech from it, so the cut was not judged (problem is null). */
  unchecked?: true;
}

/**
 * Below this scan audio quality (loud parts less than ~18 dB over the quietest, music or a crowd throughout) the
 * speech detector takes the background for speech. In the real-footage retest 57 of 59 warnings came from such clips
 * (event footage, 0.08–0.43); clean talking-head clips measured 0.47–0.87 and had none.
 */
export const NOISY_AUDIO_BELOW = 0.45;

/** Margin on the kept side of a cut at `t` seconds of the clip; 0 when the cut itself is in speech. */
export function cutMargin(env: EnergyEnvelope, t: number, side: "in" | "out"): number {
  const n = env.voiced.length;
  if (!n) return Infinity;
  const frame = Math.min(n - 1, Math.max(0, Math.floor(t / env.frameSec)));
  if (env.voiced[frame]) return 0;
  if (side === "in") {
    for (let f = frame + 1; f < n; f++) if (env.voiced[f]) return f * env.frameSec - t;
  } else {
    for (let f = frame - 1; f >= 0; f--) if (env.voiced[f]) return t - (f + 1) * env.frameSec;
  }
  return Infinity;
}

export async function checkCuts(t: Timeline, manifest: Manifest, workDir: string): Promise<CutCheck[]> {
  const envelopes = new Map<string, EnergyEnvelope | null>();
  const envelopeOf = async (clipId: string) => {
    if (!envelopes.has(clipId)) {
      const wav = manifest.clips.find((c) => c.id === clipId)?.audioWav;
      const audio = wav ? await readWavMono16(join(workDir, wav)).catch(() => null) : null;
      envelopes.set(clipId, audio ? energyEnvelope(audio.samples, audio.sampleRate) : null);
    }
    return envelopes.get(clipId)!;
  };
  const sec = (frames: bigint, fps = t.fps) => toNumber(framesToSeconds(frames, fps));
  const out: CutCheck[] = [];
  for (const p of t.pieces) {
    // Footage without speech (B-roll, ambience, music) is fine to cut in sound.
    if (!p.media.audioChannels || !p.speech) continue;
    const env = await envelopeOf(p.media.clipId);
    if (!env) continue;
    const audio = manifest.clips.find((c) => c.id === p.media.clipId)?.quality.audio;
    const unchecked = audio != null && audio < NOISY_AUDIO_BELOW;
    const start = sec(p.sourceFrame, p.media.fps);
    const fadeSec = sec(p.fade);
    for (const [side, at, source] of [
      ["in", sec(p.offset), start],
      ["out", sec(p.offset + p.duration), start + sec(p.duration)],
    ] as const) {
      if (unchecked) {
        out.push({ at, clipId: p.media.clipId, side, marginSec: NaN, fadeSec, problem: null, unchecked: true });
        continue;
      }
      const marginSec = cutMargin(env, source, side);
      out.push({ at, clipId: p.media.clipId, side, marginSec, fadeSec, problem: marginSec === 0 ? "cuts_sound" : marginSec < fadeSec ? "tight" : null });
    }
  }
  return out;
}
