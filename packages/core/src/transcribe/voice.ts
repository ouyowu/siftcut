import { disableOnnxTelemetry } from "../util/onnx.ts";
import { ensureModel, type EnsureModelOptions, type ModelFile } from "../util/model.ts";

/**
 * Is anybody speaking at all? Over water, wind and music whisper writes lines nobody said ("我可以看到你了", "字幕:CM"),
 * and reads as sure of them as of real ones. Silero VAD (MIT, Silero Team) says for every 32 ms how likely a voice is;
 * whisper.cpp and faster-whisper use the same model to cut silence out before listening. SiftCut only asks it whether a
 * line can have been said: whisper still hears the clip whole, so no word is lost at the edge of a detected stretch.
 *
 * Measured 2026-12-26 on six real shoots: of 80 lines in 63 snorkelling clips 48 have no voice near them, all invented;
 * of 139 lines of two talking-head shoots none, and none of the lines a finished cut of a 79-clip vlog had kept.
 */
export const VOICE_MODEL: ModelFile = {
  id: "voice",
  name: "voice detector",
  size: "2 MB",
  bytes: 2_204_103,
  file: "silero_vad_v6.3.onnx",
  url: "https://raw.githubusercontent.com/snakers4/silero-vad/63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01/src/silero_vad/data/silero_vad.onnx",
  sha256: "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
};

const RATE = 16000;
/** What the network takes at a time, with the end of the samples before. */
const STEP = 512;
const CONTEXT = 64;
const STEP_SEC = STEP / RATE;
/** Well under the 0.5 Silero suggests: a shout over the wind must count. */
const VOICE_AT = 0.3;
/** Less voice than this under a line, and nobody said it. The shortest real lines measured ("哇", "拜拜") had 0.4 s. */
export const MIN_VOICE_SEC = 0.2;

/** How likely a voice is, for every 32 ms of a recording. */
export type Voice = Float32Array;

export async function loadVoice(o: EnsureModelOptions = {}): Promise<(samples: Float32Array) => Promise<Voice>> {
  const path = await ensureModel(VOICE_MODEL, o);
  disableOnnxTelemetry();
  const { InferenceSession, Tensor } = await import("onnxruntime-node");
  // One thread, as its authors run it: 32 ms at a time leaves nothing to share, and more threads cost ten times the CPU.
  const session = await InferenceSession.create(path, { intraOpNumThreads: 1, interOpNumThreads: 1 });
  const sr = new Tensor("int64", BigInt64Array.from([BigInt(RATE)]), []);
  return async (samples) => {
    const voice = new Float32Array(Math.ceil(samples.length / STEP));
    let state = new Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    for (let k = 0; k < voice.length; k++) {
      const input = new Float32Array(CONTEXT + STEP);
      const from = k * STEP - CONTEXT;
      input.set(samples.subarray(Math.max(0, from), from + input.length), Math.max(0, -from));
      const out = await session.run({ input: new Tensor("float32", input, [1, input.length]), state, sr });
      voice[k] = (out.output!.data as Float32Array)[0]!;
      state = out.stateN as typeof state;
    }
    return voice;
  };
}

/** Seconds of voice between two times of the recording (all of it by default). */
export function voiceSec(voice: Voice, start = 0, end = Infinity): number {
  let n = 0;
  for (let k = Math.max(0, Math.floor(start / STEP_SEC)); k < voice.length && k * STEP_SEC < end; k++) if (voice[k]! >= VOICE_AT) n++;
  return n * STEP_SEC;
}

/** Two stretches of voice this far apart may be two people, or a click and a line: a phrase is not spread over them. */
const FAR_SEC = 3;
/** Beside the stretch with most voice, one this much weaker at the phrase's edge is not part of it. */
const STRAY = 0.25;
/** Where whisper's time is this close to the voice, whisper's stays. */
const CLOSE_SEC = 0.5;
/** The detector hears a voice a few frames after it starts. */
const ONSET_SEC = 0.1;
/** Nobody speaks faster (Mandarin runs at 4–7 characters a second): then the detector missed a part of the phrase. */
const FASTEST = 10;

/**
 * Whisper begins a phrase where the one before it ended, however long nobody spoke in between: "我们来看一下卫生间吧" from
 * 32 to 57 s, said at 55. In wind or water no silence shows it, so the line was kept with its dead air and subtitled
 * twenty seconds early; once a cut held 18 s of a clip for a line that was said later. This moves the ends of each
 * phrase to where a voice is heard. For whisper's phrases (languages written without spaces); single words are short.
 */
export function wordsAtVoice<W extends { text: string; start: number; end: number }>(words: readonly W[], voice: Voice): W[] {
  return words.map((w) => {
    const runs: { from: number; to: number; sec: number }[] = [];
    for (let k = Math.max(0, Math.floor(w.start / STEP_SEC)); k < voice.length && k * STEP_SEC < w.end; k++) {
      if (voice[k]! < VOICE_AT) continue;
      const [from, to] = [k * STEP_SEC, (k + 1) * STEP_SEC];
      const last = runs.at(-1);
      if (last && from - last.to < FAR_SEC) [last.to, last.sec] = [to, last.sec + STEP_SEC];
      else runs.push({ from, to, sec: STEP_SEC });
    }
    const most = Math.max(0, ...runs.map((r) => r.sec));
    const own = runs.filter((r) => r.sec >= most * STRAY);
    if (most < MIN_VOICE_SEC) return w;
    const [from, to] = [own[0]!.from - ONSET_SEC, own.at(-1)!.to + ONSET_SEC];
    const start = from - w.start >= CLOSE_SEC ? Math.round(from * 1000) / 1000 : w.start;
    const end = w.end - to >= CLOSE_SEC ? Math.round(to * 1000) / 1000 : w.end;
    return (w.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) / (end - start) > FASTEST ? w : { ...w, start, end };
  });
}
