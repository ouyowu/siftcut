import { disableOnnxTelemetry } from "../util/onnx.ts";
import { ensureModel, type EnsureModelOptions } from "../util/model.ts";

/**
 * Which way up a picture is, seen in the picture: a camera worn or hung writes the way it was held when recording began
 * and never again, so its rotation tag is wrong for the rest (one clip of the island shoot was upright for 61 s, then
 * hung upside down for 200 s). deep-image-orientation-detection by Duarte Barbosa (MIT; EfficientNetV2-S trained on
 * COCO and others, 98.8 % by its own account), as its author's ONNX file.
 */
export const UPRIGHT_MODEL = {
  id: "upright",
  name: "picture orientation model",
  size: "81 MB",
  bytes: 80_578_424,
  file: "orientation_model_v2.onnx",
  url: "https://huggingface.co/DuarteBarbosa/deep-image-orientation-detection/resolve/9bc7687b9fd5152e220084ca23e13e7fa1daec38/orientation_model_v2_0.9882.onnx",
  sha256: "cffe911c1dff47fbfbbd90110aaab9c07134645c460d35b3ae8832079bea91ba",
};

/** Degrees clockwise that put the picture right, in the order of the model's classes. */
const TURNS = [0, 90, 180, 270] as const;
export type Turn = (typeof TURNS)[number];
/** `score`: how sure the model is that the picture is not upright. */
export interface Turned {
  score: number;
  /** The likeliest turn that would put it right, if it is not upright. */
  turn: Exclude<Turn, 0>;
}
export interface UprightModel {
  look(paths: string[]): Promise<Turned[]>;
}

const RESIZE = 416;
const SIZE = 384;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

export async function loadUpright(o: EnsureModelOptions = {}): Promise<UprightModel> {
  const path = await ensureModel(UPRIGHT_MODEL, o);
  disableOnnxTelemetry();
  const { InferenceSession, Tensor } = await import("onnxruntime-node");
  const { RawImage } = await import("@huggingface/transformers");
  const session = await InferenceSession.create(path);
  const one = async (file: string): Promise<Turned> => {
    // As its author prepares pictures: squeezed to 416 x 416, the middle 384 x 384.
    const image = await (await (await RawImage.read(file)).rgb().resize(RESIZE, RESIZE)).center_crop(SIZE, SIZE);
    const x = new Float32Array(3 * SIZE * SIZE);
    for (let i = 0; i < SIZE * SIZE; i++) for (let c = 0; c < 3; c++) x[c * SIZE * SIZE + i] = (image.data[i * 3 + c]! / 255 - MEAN[c]!) / STD[c]!;
    const out = await session.run({ [session.inputNames[0]!]: new Tensor("float32", x, [1, 3, SIZE, SIZE]) });
    const v = Array.from(out[session.outputNames[0]!]!.data as Float32Array);
    const exp = v.map((y) => Math.exp(y - Math.max(...v)));
    const best = exp[1]! >= exp[2]! && exp[1]! >= exp[3]! ? 1 : exp[2]! >= exp[3]! ? 2 : 3;
    return { score: 1 - exp[0]! / exp.reduce((a, b) => a + b, 0), turn: TURNS[best] as Turned["turn"] };
  };
  return {
    async look(paths) {
      const out: Turned[] = [];
      for (const p of paths) out.push(await one(p));
      return out;
    },
  };
}
