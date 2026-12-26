import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BUILTIN_PRESETS,
  EDIT_BRIEF_FILE,
  IncompleteBriefError,
  PACING_TABLE,
  PresetSchema,
  briefVocabulary,
  buildParams,
  createEditBrief,
  footageSignals,
  getPreset,
  readEditBrief,
  renderPrompt,
  renderTemplate,
  resolveAnswers,
  suggestPresets,
  writeEditBrief,
  type Answers,
  type FootageSignals,
  type Preset,
} from "../src/presets/index.ts";
import { scanFolder } from "../src/scan.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import type { Transcript } from "../src/transcribe/schema.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

/** A valid answer for every required field: the first option for selects, sample text otherwise. */
function requiredAnswers(p: Preset): Answers {
  return Object.fromEntries(p.fields.filter((f) => f.required).map((f) => [f.key, f.options ? f.options[0]!.value : `sample ${f.key}`]));
}

function allAnswers(p: Preset): Answers {
  return Object.fromEntries(p.fields.map((f) => [f.key, f.options ? f.options.at(-1)!.value : `sample ${f.key}`]));
}

describe("preset library", () => {
  it("has unique ids and every preset passes its schema", () => {
    const ids = BUILTIN_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of BUILTIN_PRESETS) expect(() => PresetSchema.parse(p)).not.toThrow();
  });

  it("covers talking-head, short-form, vlog and selects", () => {
    expect(new Set(BUILTIN_PRESETS.map((p) => p.category))).toEqual(new Set(["talking-head", "short-form", "vlog", "prep"]));
  });

  it("explains every partial preset", () => {
    for (const p of BUILTIN_PRESETS.filter((x) => x.availability === "partial")) expect(p.availabilityNote, p.id).toBeDefined();
  });

  it.each(BUILTIN_PRESETS.map((p) => [p.id, p] as const))("%s renders with only the required fields, leaving no gaps", (_, p) => {
    const prompt = renderPrompt(p, resolveAnswers(p, requiredAnswers(p)).answers);
    expect(prompt).not.toMatch(/\{\{|\}\}/);
    // Optional fields without a default must sit inside {{#key}} sections, so nothing reads "not specified".
    expect(prompt).not.toContain("not specified");
  });

  it.each(BUILTIN_PRESETS.map((p) => [p.id, p] as const))("%s puts every filled-in text answer into the prompt", (_, p) => {
    const answers = allAnswers(p);
    const prompt = renderPrompt(p, resolveAnswers(p, answers).answers);
    for (const f of p.fields.filter((x) => !x.options)) expect(prompt, f.key).toContain(answers[f.key]);
    for (const f of p.fields.filter((x) => x.options && !x.bindsTo)) {
      const o = f.options!.find((x) => x.value === answers[f.key])!;
      expect(prompt, f.key).toContain(o.prompt ?? o.label.en);
    }
  });
});

describe("answers and params", () => {
  const explainer = getPreset("explainer");

  it("fills defaults and reports missing required fields", () => {
    const r = resolveAnswers(explainer, {});
    expect(r.missing.map((f) => f.key)).toEqual(["topic", "audience"]);
    expect(r.answers.pacing).toBe("standard");
  });

  it("rejects unknown keys and values outside a select's options", () => {
    const r = resolveAnswers(explainer, { topic: "x", audience: "toddlers", colour: "red" });
    expect(r.errors).toHaveLength(2);
    expect(r.errors.join(" ")).toMatch(/colour/);
    expect(r.errors.join(" ")).toMatch(/toddlers/);
  });

  it("treats whitespace-only answers as empty", () => {
    expect(resolveAnswers(explainer, { topic: "   ", audience: "expert" }).missing.map((f) => f.key)).toEqual(["topic"]);
  });

  it("binds length, pacing and aspect into params", () => {
    const p = buildParams(explainer, { topic: "x", audience: "expert", targetLength: "480", pacing: "tight" });
    expect(p).toMatchObject({ targetDurationSec: 480, pacing: "tight", ...PACING_TABLE.tight, aspect: "16:9", order: "story" });
    expect(buildParams(explainer, { targetLength: "auto" }).targetDurationSec).toBeNull();
  });

  it("uses each preset's own defaults", () => {
    const short = getPreset("short-clip");
    expect(buildParams(short, resolveAnswers(short, requiredAnswers(short)).answers)).toMatchObject({ aspect: "9:16", pacing: "tight", targetDurationSec: 60 });
    const event = getPreset("event-recap");
    expect(buildParams(event, resolveAnswers(event, requiredAnswers(event)).answers)).toMatchObject({ order: "time", dropRetakes: false, pacing: "relaxed" });
  });

  it("keeps every pacing level's handle inside 80–150 ms", () => {
    for (const { padSec } of Object.values(PACING_TABLE)) {
      expect(padSec).toBeGreaterThanOrEqual(0.08);
      expect(padSec).toBeLessThanOrEqual(0.15);
    }
  });

  it("states the length limit in the prompt", () => {
    const prompt = renderPrompt(explainer, { topic: "x", audience: "expert", targetLength: "480" });
    expect(prompt).toContain("at most 8 minutes");
  });
});

describe("renderTemplate", () => {
  const known = new Set(["a", "b"]);
  it("renders sections only when their value is filled", () => {
    expect(renderTemplate("x{{#a}} [{{a}}]{{/a}}{{#b}} [{{b}}]{{/b}}", { a: "1" }, known)).toBe("x [1]");
  });
  it("throws on fields the preset does not declare", () => {
    expect(() => renderTemplate("{{c}}", {}, known)).toThrow(/unknown field "c"/);
    expect(() => renderTemplate("{{#c}}x{{/c}}", {}, known)).toThrow(/unknown field "c"/);
    expect(() => renderTemplate("{{a b}}", {}, known)).toThrow(/malformed/);
  });
});

describe("edit brief", () => {
  it("lists what is missing", () => {
    try {
      createEditBrief("review", { product: "Pocket 3" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(IncompleteBriefError);
      expect((e as IncompleteBriefError).missing.map((f) => f.key)).toEqual(["verdict"]);
    }
    expect(() => createEditBrief("nope", {})).toThrow(/unknown preset/);
  });

  it("round-trips through edit_brief.json next to the manifest", async () => {
    const dir = await mkdtemp(join(tmpdir(), "siftcut-brief-"));
    try {
      const brief = createEditBrief("explainer", { topic: "Color grading", audience: "beginner" }, { createdAt: "2026-01-01T00:00:00.000Z" });
      const path = await writeEditBrief(join(dir, "manifest.json"), brief);
      expect(path).toBe(join(dir, EDIT_BRIEF_FILE));
      expect(await readEditBrief(path)).toEqual(brief);
      expect(brief.prompt).toContain("Color grading");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("names suggested for transcribe --vocab", () => {
  it("takes the answers that name things, not the rest", () => {
    const review = createEditBrief("review", { product: "DJI Osmo Pocket 3", verdict: "recommend", buyer: "deciding" });
    expect(briefVocabulary(review)).toBe("DJI Osmo Pocket 3");
    const event = createEditBrief("event-recap", { event: "Mia and Tom's wedding", keyMoments: "the vows", people: "Mia, Tom, Father Ruiz" });
    expect(briefVocabulary(event)).toBe("Mia and Tom's wedding, Mia, Tom, Father Ruiz");
    expect(briefVocabulary(createEditBrief("selects", { purpose: "edit" }))).toBeNull();
    // A topic is a sentence, not a name: as whisper's prompt it made it drop "sorry" and restarts.
    expect(briefVocabulary(createEditBrief("explainer", { topic: "How to set up a tripod", audience: "beginner" }))).toBeNull();
    expect(briefVocabulary({ presetId: "review", answers: { product: "x".repeat(900) } })).toHaveLength(400);
  });

  it("marks only short text fields, in every preset that asks for a name", () => {
    for (const p of BUILTIN_PRESETS) for (const f of p.fields) if (f.vocabulary) expect(f.type, `${p.id}.${f.key}`).not.toBe("select");
    expect(BUILTIN_PRESETS.filter((p) => p.fields.some((f) => f.vocabulary)).map((p) => p.id).sort()).toEqual(["event-recap", "interview", "review"]);
  });
});

describe("suggestPresets", () => {
  const base: FootageSignals = { clips: 0, totalSec: 0, medianClipSec: 0, speechRatio: 0, clipsWithSpeechRatio: 0, speechSource: "transcript", portrait: false };
  const top = (s: Partial<FootageSignals>) => suggestPresets({ ...base, ...s });

  it("talking head: a few long clips full of speech", () => {
    const r = top({ clips: 3, totalSec: 1500, medianClipSec: 500, speechRatio: 0.8, clipsWithSpeechRatio: 1 });
    expect(getPreset(r.ranked[0]!.presetId).category).toBe("talking-head");
    expect(r.notes.map((n) => n.en).join(" ")).toMatch(/look alike/);
  });

  it("vlog: many short clips with some talking", () => {
    expect(top({ clips: 80, totalSec: 1800, medianClipSec: 15, speechRatio: 0.4, clipsWithSpeechRatio: 0.5 }).ranked[0]!.presetId).toBe("narrated-vlog");
  });

  it("event: many short clips, little speech", () => {
    expect(top({ clips: 57, totalSec: 1400, medianClipSec: 20, speechRatio: 0.15, clipsWithSpeechRatio: 0.3 }).ranked[0]!.presetId).toBe("event-recap");
  });

  it("short: vertical, talky, under 10 minutes", () => {
    expect(top({ clips: 2, totalSec: 120, medianClipSec: 60, speechRatio: 0.9, clipsWithSpeechRatio: 1, portrait: true }).ranked[0]!.presetId).toBe("short-clip");
  });

  it("warns when speech is only estimated from audio", () => {
    expect(top({ clips: 1, speechSource: "audio" }).notes.map((n) => n.en).join(" ")).toMatch(/estimated/);
  });
});

describe("footageSignals on the generated fixtures", () => {
  let workDir: string;
  let manifest: Manifest;
  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-sig-"));
    manifest = (await scanFolder(FOOTAGE_DIR, { workDir })).manifest;
  }, 120_000);
  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("summarises candidate clips and estimates speech from audio without transcripts", () => {
    const s = footageSignals(manifest);
    const candidates = manifest.clips.filter((c) => c.status === "candidate");
    expect(s.clips).toBe(candidates.length);
    expect(s.totalSec).toBeCloseTo(candidates.reduce((a, c) => a + c.durationSec, 0), 1);
    expect(s.speechSource).toBe("audio");
    expect(s.portrait).toBe(false);
    expect(s.speechRatio).toBeGreaterThan(0);
    expect(s.speechRatio).toBeLessThanOrEqual(1);
  });

  it("switches to measured speech once every clip with audio has a transcript", () => {
    const withAudio = manifest.clips.filter((c) => c.status === "candidate" && c.audio && !c.flags.noAudio);
    const silentTranscripts = new Map<string, Transcript>(
      withAudio.map((c) => [c.id, { schema: "siftcut.transcript", version: 1, revision: 2, clipId: c.id, model: "t", language: "en", vocabulary: null, discarded: null, unheard: [], sourceMtimeMs: 0, durationSec: c.durationSec, words: [], sentences: [] }]),
    );
    const s = footageSignals(manifest, silentTranscripts);
    expect(s.speechSource).toBe("transcript");
    expect(s.speechRatio).toBe(0);
  });
});
