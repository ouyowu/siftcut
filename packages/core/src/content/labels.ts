import type { Localized } from "../presets/schema.ts";

/**
 * What CLIP is asked about each frame, as "a photo of <prompt>". Kept general on purpose: they are the same for every
 * shoot, so nothing is tuned to one set of footage. Tried on the real-footage test.
 */
export interface ContentLabel {
  id: string;
  prompt: string;
  name: Localized;
}

const L = (id: string, prompt: string, en: string, zh: string): ContentLabel => ({ id, prompt, name: { en, zh } });

export const CONTENT_LABELS: readonly ContentLabel[] = [
  L("landscape", "a landscape", "landscape", "风景"),
  L("sea", "a beach or the sea", "beach / sea", "海边"),
  L("mountains", "mountains", "mountains", "山"),
  L("street", "a city street", "street", "街道"),
  L("buildings", "buildings", "buildings", "建筑"),
  L("temple", "a temple or church", "temple / church", "寺庙 / 教堂"),
  L("market", "a market", "market", "市场"),
  L("food", "food", "food", "美食"),
  L("cafe", "a restaurant or cafe", "restaurant / cafe", "餐厅 / 咖啡馆"),
  L("people", "people", "people", "人物"),
  L("crowd", "a crowd", "crowd", "人群"),
  L("dancing", "people dancing", "dancing", "跳舞"),
  L("performance", "a performance or ceremony", "performance / ceremony", "表演 / 仪式"),
  L("talking", "a person talking to the camera", "talking to camera", "对镜头说话"),
  L("transport", "a car, train or plane", "car / train / plane", "交通工具"),
  L("room", "a hotel room", "room", "房间"),
  L("sunset", "a sunset", "sunset", "日落"),
  L("night", "a night scene", "night", "夜景"),
  L("animals", "animals", "animals", "动物"),
  L("nature", "nature and trees", "nature", "自然"),
  // Without it 512 of 816 frames of a snorkelling episode read as "the ground" or "only sky", with it 114 (2026-12-26);
  // of 1,060 frames of a city trip one reads as under water.
  L("underwater", "the underwater world", "underwater", "水下"),
];

/** Shots nobody meant to take, or that cannot be used. Their summed probability is a frame's `unusable` score. */
export const UNUSABLE_LABELS: readonly ContentLabel[] = [
  L("accident", "a photo taken by accident", "taken by accident", "误拍"),
  L("blurry", "a blurry out-of-focus photo", "blurry", "模糊失焦"),
  L("back", "a close-up of someone's back", "someone's back", "别人的背影"),
  L("ground", "the ground or floor", "the ground", "地面"),
  L("wall", "a wall or furniture filling the frame", "a wall or furniture", "墙或家具挡满画面"),
  L("dark", "a very dark photo", "too dark", "太暗"),
  L("sky", "the sky with nothing else", "only sky", "只有天空"),
];

export const ALL_LABELS: readonly ContentLabel[] = [...CONTENT_LABELS, ...UNUSABLE_LABELS];

/**
 * Shot size, asked as its own choice. Described rather than named ("a wide shot" alone was vaguer): on the
 * real-footage test the misfire against a bench came out close-up (0.90–0.97), the courtyard wide, the dancers medium.
 */
export const FRAMING_LABELS: readonly ContentLabel[] = [
  L("wide", "a wide establishing shot showing the whole place", "wide", "远景"),
  L("medium", "a medium shot showing people from the waist up", "medium", "中景"),
  L("close", "a close-up of a face or a small object", "close-up", "特写"),
];
