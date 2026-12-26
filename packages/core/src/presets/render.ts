import { rejectLinkedOutput } from "../paths.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { manifestDir } from "../scan.ts";
import { BUILTIN_PRESETS, DIRECTOR_CONTRACT, DIRECTOR_PREAMBLE, getPreset } from "./library.ts";
import { pacingFromFilm } from "./like.ts";
import { EditBriefSchema, type FilmPacing, EditParamsSchema, type Answers, type EditBrief, type EditParams, type Pacing, type Preset, type PresetField } from "./schema.ts";

export const EDIT_BRIEF_FILE = "edit_brief.json";

/** Pause and handle per pacing level. Handles stay inside CLAUDE.md's 80–150 ms. */
export const PACING_TABLE: Record<Pacing, { maxPauseSec: number; padSec: number }> = {
  relaxed: { maxPauseSec: 0.8, padSec: 0.15 },
  standard: { maxPauseSec: 0.45, padSec: 0.12 },
  tight: { maxPauseSec: 0.25, padSec: 0.08 },
};

const BASE_PARAMS = { pacing: "standard", dropRetakes: true, keepFillers: false, order: "story", targetDurationSec: null, aspect: "16:9" } as const;

export interface ResolvedAnswers {
  /** Trimmed answers with defaults filled in; empty optional fields are left out. */
  answers: Answers;
  /** Required fields that are still empty. */
  missing: PresetField[];
  /** Unknown keys and values that are not one of a select's options. */
  errors: string[];
}

export function resolveAnswers(preset: Preset, raw: Answers): ResolvedAnswers {
  const errors: string[] = [];
  const known = new Set(preset.fields.map((f) => f.key));
  for (const k of Object.keys(raw)) if (!known.has(k)) errors.push(`"${k}" is not a field of preset ${preset.id} (fields: ${[...known].join(", ")})`);

  const answers: Answers = {};
  const missing: PresetField[] = [];
  for (const f of preset.fields) {
    const v = (raw[f.key] ?? "").trim() || f.default || "";
    if (!v) {
      if (f.required) missing.push(f);
      continue;
    }
    if (f.options && !f.options.some((o) => o.value === v)) {
      errors.push(`"${v}" is not a valid ${f.key} (choose: ${f.options.map((o) => o.value).join(", ")})`);
      continue;
    }
    answers[f.key] = v;
  }
  return { answers, missing, errors };
}

export function buildParams(preset: Preset, answers: Answers): EditParams {
  const p: Record<string, unknown> = { ...BASE_PARAMS, ...preset.defaults };
  for (const f of preset.fields) {
    const v = answers[f.key];
    if (!f.bindsTo || v === undefined) continue;
    p[f.bindsTo] = f.bindsTo === "targetDurationSec" ? (v === "auto" ? null : Number(v)) : v;
  }
  const pacing = p.pacing as Pacing;
  return EditParamsSchema.parse({ ...p, ...PACING_TABLE[pacing] });
}

/**
 * Tiny template language: `{{key}}` inserts a value, `{{#key}}…{{/key}}` keeps its body only when
 * the value is non-empty. Referencing a key that is not in `known` is a bug in the preset, so it throws.
 */
export function renderTemplate(template: string, values: Record<string, string>, known: ReadonlySet<string>): string {
  const check = (k: string) => {
    if (!known.has(k)) throw new Error(`template references unknown field "${k}"`);
  };
  const withSections = template.replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, k: string, body: string) => {
    check(k);
    return values[k] ? body : "";
  });
  const out = withSections.replace(/\{\{([^}]*)\}\}/g, (_, k: string) => {
    if (!/^\w+$/.test(k)) throw new Error(`malformed placeholder "{{${k}}}"`);
    check(k);
    return values[k] ?? "not specified";
  });
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** The phrase a field contributes to the prompt: the option's English wording for selects, the text itself otherwise. */
function promptValue(f: PresetField, v: string): string {
  const o = f.options?.find((x) => x.value === v);
  return o ? (o.prompt ?? o.label.en) : v;
}

function constraintsBlock(p: EditParams): string {
  const lines = [
    p.targetDurationSec === null
      ? "- No fixed length."
      : `- Final length: at most ${formatDuration(p.targetDurationSec)}. If the essential material is longer, keep the essentials and say what you would cut next.`,
    `- Aspect ratio of the delivery: ${p.aspect}.`,
    p.order === "story"
      ? "- Order: you decide the order that best serves the story."
      : `- Order: keep the shooting order (${p.order === "time" ? "by recording time, falling back to file name when the time is unreliable" : "by file name"}); only move a clip when its content clearly belongs elsewhere, and say so.`,
    p.dropRetakes ? "- Retakes: keep one version of each repeated line." : "- Repeated lines are not retakes here; do not drop a line only because its text repeats.",
    p.keepFillers ? "- Fillers (um, uh, you know) may stay where they sound natural." : "- Cut fillers (um, uh, you know) where the cut does not sound abrupt.",
    `- Pauses inside kept speech: at most about ${p.maxPauseSec.toFixed(2)} s. The planner trims longer ones, except those you mark in keepPauses, which this limit does not apply to.`,
  ];
  return `Hard limits (the planner enforces these again after you):\n${lines.join("\n")}`;
}

function formatDuration(sec: number): string {
  if (sec < 120) return `${sec} seconds`;
  const m = sec / 60;
  return `${Number.isInteger(m) ? m : m.toFixed(1)} minutes`;
}

function likeBlock(film: FilmPacing): string | null {
  const parts = [
    film.pauses && `keeps pauses between lines of about ${film.pauses.medianSec.toFixed(2)} s, rarely longer than ${film.pauses.p90Sec.toFixed(2)} s`,
    film.shots && `changes the picture about every ${film.shots.medianSec.toFixed(1)} s`,
    film.rhythm && `holds half its shots between ${film.rhythm.shotSec.p25.toFixed(1)} and ${film.rhythm.shotSec.p75.toFixed(1)} s`,
  ].filter(Boolean);
  return parts.length ? `The user's own finished film ${parts.join(" and ")}. Cut to that rhythm.` : null;
}

export function renderPrompt(preset: Preset, answers: Answers, params: EditParams = buildParams(preset, answers), like?: FilmPacing): string {
  const values: Record<string, string> = {};
  for (const f of preset.fields) {
    const v = answers[f.key];
    if (v) values[f.key] = promptValue(f, v);
  }
  const body = renderTemplate(preset.prompt, values, new Set(preset.fields.map((f) => f.key)));
  const rhythm = like && likeBlock(like);
  return [DIRECTOR_PREAMBLE, body, ...(rhythm ? [rhythm] : []), constraintsBlock(params), DIRECTOR_CONTRACT].join("\n\n");
}

export class IncompleteBriefError extends Error {
  constructor(
    readonly presetId: string,
    readonly missing: PresetField[],
    readonly problems: string[],
  ) {
    const parts = [...problems];
    if (missing.length) parts.push(`missing required: ${missing.map((f) => f.key).join(", ")}`);
    super(`preset ${presetId}: ${parts.join("; ")}`);
    this.name = "IncompleteBriefError";
  }
}

export interface CreateBriefOptions {
  presets?: readonly Preset[];
  /** ISO timestamp; injectable so tests are deterministic. */
  createdAt?: string;
  /** A finished film's measured pacing (`brief --like`): its pause limit replaces the pacing answer's. */
  like?: FilmPacing;
}

/** Validate answers against a preset and resolve them into an edit brief. Throws IncompleteBriefError. */
export function createEditBrief(presetId: string, raw: Answers, o: CreateBriefOptions = {}): EditBrief {
  const preset = getPreset(presetId, o.presets ?? BUILTIN_PRESETS);
  const fromFilm = o.like && pacingFromFilm(o.like, PACING_TABLE);
  const pacingField = preset.fields.find((f) => f.bindsTo === "pacing");
  // The film decides the pacing, whatever was answered: the prompt's "Pacing:" line then agrees with the limits.
  const { answers, missing, errors } = resolveAnswers(preset, fromFilm && pacingField ? { ...raw, [pacingField.key]: fromFilm.pacing } : raw);
  if (missing.length || errors.length) throw new IncompleteBriefError(preset.id, missing, errors);
  let params = buildParams(preset, answers);
  if (fromFilm) params = { ...params, ...PACING_TABLE[fromFilm.pacing], ...fromFilm };
  return EditBriefSchema.parse({
    schema: "siftcut.edit_brief",
    version: 1,
    createdAt: o.createdAt ?? new Date().toISOString(),
    presetId: preset.id,
    answers,
    params,
    prompt: renderPrompt(preset, answers, params, o.like),
    ...(o.like && { like: o.like }),
  });
}

/** Writes edit_brief.json next to the manifest and returns its path. */
export async function writeEditBrief(manifestPath: string, brief: EditBrief): Promise<string> {
  const out = join(manifestDir(manifestPath), EDIT_BRIEF_FILE);
  rejectLinkedOutput(out);
  await writeFile(out, `${JSON.stringify(EditBriefSchema.parse(brief), null, 2)}\n`);
  return out;
}

/**
 * The brief's answers that name things (fields marked `vocabulary`), joined as a suggestion for `transcribe --vocab`.
 * Not passed to whisper automatically: its prompt also sets the style, and a clean prompt made it drop "sorry" and
 * restarts, which retake detection needs (first real-footage test, 2026-12-01). whisper.cpp only reads the last
 * ~224 tokens of its prompt, so this stays short.
 */
export function briefVocabulary(brief: Pick<EditBrief, "presetId" | "answers">, maxChars = 400): string | null {
  const preset = BUILTIN_PRESETS.find((p) => p.id === brief.presetId);
  const words = (preset?.fields ?? []).filter((f) => f.vocabulary).map((f) => brief.answers[f.key]?.trim()).filter((x): x is string => !!x);
  return words.length ? words.join(", ").slice(0, maxChars) : null;
}

export async function readEditBrief(path: string): Promise<EditBrief> {
  return EditBriefSchema.parse(JSON.parse(await readFile(path, "utf8")));
}
