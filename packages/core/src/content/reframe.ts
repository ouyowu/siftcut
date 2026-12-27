import { disableOnnxTelemetry } from "../util/onnx.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkSiftcutHome, defaultModelsDir } from "../paths.ts";
import { reportHubDownload, type EnsureModelOptions } from "../util/model.ts";
import { CLIP_DOWNLOAD, CLIP_MODEL } from "./clip.ts";

/**
 * Where a narrower frame (a vertical version of landscape footage) should sit across a shot, as AutoFlip (Google
 * MediaPipe) does it: follow the main subject. A detector (DETR ResNet-50, Xenova/detr-resnet-50, 8-bit, 43 MB) finds
 * people, animals and food; when one is large and certain (`SUBJECT_AREA`, `SUBJECT_SCORE`) the frame centres on it. Shots
 * without one (landscapes, wide shots, crowds of small people) keep the window whose CLIP vector is closest to the whole
 * frame's: the part that shows best what the shot is of.
 *
 * Compared on real event frames: the detector followed a dancer in the foreground where CLIP drifted to the background;
 * CLIP kept a shrine in a wide shot where the detector chased people at the edge. YOLOS-tiny (9.7 MB) saw "teddy bears"
 * where DETR saw a dancer, so DETR it is.
 *
 * Judged on every thumbnail of the part used (up to MAX_FRAMES), not one: the window must hold the main subject in all
 * of them. Where it cannot (the subject is wider than the window, or moves across the frame), or where any clearly
 * visible person would be cut in two at the window's edge wherever it sits, nothing is cropped: the whole frame is
 * fitted over a blurred, enlarged copy of itself (`fit: "blur"`), as AutoFlip pads what it cannot crop. A first vertical
 * cut of the Japan footage, cropped from one frame each, showed half heads throughout.
 */
export const DETECTOR_MODEL = "Xenova/detr-resnet-50";
/** Share of the frame a subject's box covers (times its score) to be followed. */
export const SUBJECT_AREA = 0.1;
export const SUBJECT_SCORE = 0.9;
const SUBJECTS = new Set(["person", "dog", "cat", "bird", "horse", "bowl", "cake", "pizza", "sandwich", "donut"]);
const WINDOWS = 7;
/** A person or animal this large (share of the frame, times its score) must not be cut in two by the window's edge. */
export const NOTABLE_AREA = 0.02;
/** Cut in two: between these shares of its width inside the window. */
const CUT = [0.15, 0.85] as const;
export const MAX_FRAMES = 3;

export interface Box {
  label: string;
  score: number;
  /** 0–1 of the frame. */
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

/** Width of the kept window as a share of the source width: 9:16 out of 16:9 is 0.316. 1 when nothing is cut. */
export const windowWidth = (source: { width: number; height: number }, target: { width: number; height: number }) =>
  Math.min(1, target.width / target.height / (source.width / source.height));

/** Keeps a window of `width` inside the frame. */
export const clampCenter = (x: number, width: number) => Math.min(1 - width / 2, Math.max(width / 2, x));

/** Where the window sits (its centre, 0–1 across), or `blur`: the whole frame over a blurred copy. */
export type Placement = { x: number; why: string } | { fit: "blur"; why: string };

/**
 * The window for a shot from the detector's boxes on each of its frames. `elsewhere`: the centre to use when no main
 * subject is found (CLIP's choice), asked only then.
 */
export async function placeWindow(frames: Box[][], width: number, elsewhere: () => Promise<number>): Promise<Placement> {
  if (width >= 1) return { x: 0.5, why: "the whole width fits" };
  const area = (b: Box) => (b.xmax - b.xmin) * (b.ymax - b.ymin) * b.score;
  const sure = frames.map((f) => f.filter((b) => SUBJECTS.has(b.label) && b.score >= SUBJECT_SCORE));
  const mains = sure.map((f) => f.sort((a, b) => area(b) - area(a))[0]).filter((b): b is Box => !!b && area(b) >= SUBJECT_AREA);
  const notable = sure.flat().filter((b) => area(b) >= NOTABLE_AREA);
  const cuts = (x: number) =>
    notable.some((b) => {
      const inside = Math.max(0, Math.min(b.xmax, x + width / 2) - Math.max(b.xmin, x - width / 2)) / (b.xmax - b.xmin || 1);
      return inside > CUT[0] && inside < CUT[1];
    });
  let [from, to, want, why] = [width / 2, 1 - width / 2, 0.5, "keeps what the shot is of"];
  if (mains.length) {
    const [left, right] = [Math.min(...mains.map((b) => b.xmin)), Math.max(...mains.map((b) => b.xmax))];
    if (right - left > width) return { fit: "blur", why: "shows the whole frame over a blurred copy: the main subject is wider than the frame, or moves across it" };
    [from, to, want, why] = [Math.max(from, right - width / 2), Math.min(to, left + width / 2), (left + right) / 2, "follows the main subject"];
  } else want = await elsewhere();
  // The wanted place, else the nearest that cuts nobody in two.
  const steps = 40;
  const places = Array.from({ length: steps + 1 }, (_, k) => from + ((to - from) * k) / steps).concat(clampCenter(want, width));
  const best = places.filter((x) => x >= from - 1e-9 && x <= to + 1e-9 && !cuts(x)).sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0];
  if (best === undefined) return { fit: "blur", why: "shows the whole frame over a blurred copy: any crop would cut someone in two" };
  return { x: Math.round(best * 1000) / 1000, why };
}

export interface Reframer {
  /** Where the window sits for a shot, judged on its thumbnails. */
  place(images: string[], width: number): Promise<Placement>;
}

/** Loads the detector and CLIP's image model (both cached in the models folder). */
/** For the download's progress: the detector as transformers.js stores it (q8), measured. */
export const DETECTOR_DOWNLOAD = { id: "detector", name: "model that finds each shot's subject", size: "43 MB", bytes: 43_118_592 };

export async function loadReframer(o: EnsureModelOptions = {}): Promise<Reframer> {
  disableOnnxTelemetry();
  const pkg = "@huggingface/transformers";
  const { pipeline, env, RawImage, AutoProcessor, CLIPVisionModelWithProjection } = await import(pkg);
  if (!o.modelsDir && !process.env.SIFTCUT_MODELS_DIR?.trim()) checkSiftcutHome();
  env.cacheDir = join(o.modelsDir ?? defaultModelsDir(), "transformers");
  // Both may be missing: `montage --aspect 9:16` without `tag` before it downloads CLIP here too.
  const detector = reportHubDownload(DETECTOR_DOWNLOAD, env.cacheDir, !existsSync(join(env.cacheDir, DETECTOR_MODEL)), o);
  const clip = reportHubDownload(CLIP_DOWNLOAD, env.cacheDir, !existsSync(join(env.cacheDir, CLIP_MODEL)), o);
  const [detect, processor, vision] = await Promise.all([
    pipeline("object-detection", DETECTOR_MODEL, { dtype: "q8", progress_callback: detector.progress_callback }),
    AutoProcessor.from_pretrained(CLIP_MODEL, { progress_callback: clip.progress_callback }),
    CLIPVisionModelWithProjection.from_pretrained(CLIP_MODEL, { dtype: "q8", progress_callback: clip.progress_callback }),
  ]).catch((e: Error) => {
    throw new Error(`Could not load ${DETECTOR_MODEL} (downloaded once from huggingface.co into ${env.cacheDir}): ${e.message}`);
  });
  detector.end();
  clip.end();
  const embed = async (img: unknown) => {
    const e = Array.from((await vision(await processor(img))).image_embeds.data as Float32Array);
    const n = Math.hypot(...e) || 1;
    return e.map((x) => x / n);
  };
  // The window whose CLIP vector is closest to the whole frame's.
  const clipCenter = async (image: string, width: number) => {
    const img = await RawImage.read(image);
    const whole = await embed(img);
    let best = { x: 0.5, score: -Infinity };
    for (let k = 0; k < WINDOWS; k++) {
      const x = width / 2 + (k * (1 - width)) / (WINDOWS - 1);
      const left = Math.round((x - width / 2) * img.width);
      const crop = await img.crop([left, 0, Math.min(img.width - 1, left + Math.round(width * img.width) - 1), img.height - 1]);
      const v = await embed(crop);
      const score = v.reduce((s: number, a: number, i: number) => s + a * whole[i]!, 0);
      if (score > best.score) best = { x, score };
    }
    return best.x;
  };
  return {
    async place(images, width) {
      if (width >= 1 || !images.length) return { x: 0.5, why: "the whole width fits" };
      const frames: Box[][] = [];
      for (const image of images) {
        const found = (await detect(image, { threshold: 0.5, percentage: true })) as { label: string; score: number; box: Omit<Box, "label" | "score"> }[];
        frames.push(found.map((b) => ({ label: b.label, score: b.score, ...b.box })));
      }
      return placeWindow(frames, width, () => clipCenter(images[Math.floor(images.length / 2)]!, width));
    },
  };
}
