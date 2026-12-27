import { disableOnnxTelemetry } from "../util/onnx.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { reportHubDownload, type EnsureModelOptions } from "../util/model.ts";
import { checkSiftcutHome, defaultModelsDir } from "../paths.ts";

/**
 * CLIP (OpenAI, ViT-B/32), as converted to ONNX for transformers.js (Xenova/clip-vit-base-patch32, 8-bit). Runs on this
 * computer; downloaded once (~156 MB) into the models folder, next to the whisper models.
 */
export const CLIP_MODEL = "Xenova/clip-vit-base-patch32";
/** CLIP's trained temperature (exp(logit_scale) ≈ 100): what the zero-shot pipeline uses for its softmax. */
const LOGIT_SCALE = 100;
const BATCH = 8;

export interface ClipResult {
  /** Unit-length image vector: frames that look alike point the same way. */
  embedding: Float32Array;
  /** Per label group: softmax over its labels, in their order. */
  probs: Float32Array[];
}

export interface ClipModel {
  /** One result per image, in order. */
  classify(paths: string[]): Promise<ClipResult[]>;
  /** The label groups again for an image vector made earlier, so new labels need no new look at the pictures. */
  probs(embedding: Float32Array): Float32Array[];
  /** Unit-length vector of a text, to search frames by what they show. */
  embedText(texts: string[]): Promise<Float32Array[]>;
}

function unit(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  const s = 1 / Math.sqrt(n || 1);
  return Float32Array.from(v, (x) => x * s);
}

const rows = (t: { data: ArrayLike<number>; dims: number[] }) => Array.from({ length: t.dims[0]! }, (_, i) => unit(Array.prototype.slice.call(t.data, i * t.dims[1]!, (i + 1) * t.dims[1]!)));

/** Loads CLIP and readies the label texts ("a photo of …"); each group is one choice (its probabilities sum to 1). */
/** For the download's progress: the four files of CLIP as transformers.js stores them (q8), measured. */
export const CLIP_DOWNLOAD = { id: "clip", name: "image model", size: "156 MB", bytes: 155_869_184 };

export async function loadClip(groups: readonly (readonly string[])[], o: EnsureModelOptions = {}): Promise<ClipModel> {
  // Loaded only here: a native runtime that the other commands never need (and the npm package installs separately).
  disableOnnxTelemetry();
  const { AutoProcessor, AutoTokenizer, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, RawImage, env } = await import("@huggingface/transformers");
  if (!o.modelsDir && !process.env.SIFTCUT_MODELS_DIR?.trim()) checkSiftcutHome();
  env.cacheDir = join(o.modelsDir ?? defaultModelsDir(), "transformers");
  const report = reportHubDownload(CLIP_DOWNLOAD, env.cacheDir, !existsSync(join(env.cacheDir, CLIP_MODEL)), o);
  const { progress_callback } = report;
  const [tokenizer, processor, text, vision] = await Promise.all([
    AutoTokenizer.from_pretrained(CLIP_MODEL, { progress_callback }),
    AutoProcessor.from_pretrained(CLIP_MODEL, { progress_callback }),
    CLIPTextModelWithProjection.from_pretrained(CLIP_MODEL, { dtype: "q8", progress_callback }),
    CLIPVisionModelWithProjection.from_pretrained(CLIP_MODEL, { dtype: "q8", progress_callback }),
  ]).catch((e: Error) => {
    throw new Error(`Could not load ${CLIP_MODEL} (downloaded once from huggingface.co into ${env.cacheDir}): ${e.message}`);
  });
  report.end();
  const embedText = async (texts: string[]) => rows((await text(tokenizer(texts, { padding: true, truncation: true }))).text_embeds);
  const labelGroups = await Promise.all(groups.map((prompts) => embedText(prompts.map((p) => `a photo of ${p}`))));
  const probs = (embedding: Float32Array) =>
    labelGroups.map((labels) => {
      const logits = labels.map((l) => LOGIT_SCALE * l.reduce((s, x, k) => s + x * embedding[k]!, 0));
      const max = Math.max(...logits);
      const exp = logits.map((x) => Math.exp(x - max));
      const sum = exp.reduce((a, b) => a + b, 0);
      return Float32Array.from(exp, (x) => x / sum);
    });
  return {
    embedText,
    probs,
    async classify(paths) {
      const out: ClipResult[] = [];
      for (let i = 0; i < paths.length; i += BATCH) {
        const images = await Promise.all(paths.slice(i, i + BATCH).map((p) => RawImage.read(p)));
        const { pixel_values } = await processor(images);
        for (const embedding of rows((await vision({ pixel_values })).image_embeds)) out.push({ embedding, probs: probs(embedding) });
      }
      return out;
    },
  };
}
