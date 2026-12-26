import { rejectLinkedOutput } from "../paths.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { noopProgress, type ProgressHandler } from "../events.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { mapLimit, run } from "../util/exec.ts";
import { COLOR_PLAN_FILE, readColorPlan } from "./detect.ts";
import { buildLut, readCube, writeCube, type Lut3D, type SignalRange } from "./lut.ts";
import { getProfile } from "./profiles.ts";
import { ColorPlanSchema, type ColorPlan } from "./schema.ts";

export interface LutGroup {
  /** LUT path relative to the manifest directory. */
  lut: string;
  profile: string;
  range: SignalRange;
  look: string;
  clips: string[];
}

export interface ApplyColorResult {
  plan: ColorPlan;
  groups: LutGroup[];
  /** Clips left without a LUT, and why. */
  skipped: Array<{ clip: string; code: "unknown-profile" | "needs-official-lut"; profile: string | null; reason: string }>;
  previews: number;
}

export interface ApplyColorOptions {
  /** Render a before | after still per clip (color/preview/<id>.jpg). */
  preview?: boolean;
  /** LUT grid size; 65 (default) halves interpolation error on saturated colours vs 33, and Resolve takes both. */
  size?: number;
  tools?: Partial<ToolPaths>;
  concurrency?: number;
  onProgress?: ProgressHandler;
}

export const lutFileName = (profile: string, range: SignalRange, look: string) => `${profile}_${range}_${look}.cube`;

/** Writes one LUT per (profile, range, look) into color/luts/, optionally previews, and updates color.json. */
export async function applyColor(manifestPath: string, o: ApplyColorOptions = {}): Promise<ApplyColorResult> {
  const emit = o.onProgress ?? noopProgress;
  const tools = resolveToolPaths(o.tools);
  const workDir = manifestDir(manifestPath);
  const planPath = join(workDir, COLOR_PLAN_FILE);
  rejectLinkedOutput(planPath);
  const plan = await readColorPlan(planPath);
  const manifest = await readManifest(manifestPath);
  const lutDir = join(workDir, "color", "luts");
  const previewDir = join(workDir, "color", "preview");
  rejectLinkedOutput(join(workDir, "color"));
  rejectLinkedOutput(lutDir);
  if (o.preview) rejectLinkedOutput(previewDir);
  await mkdir(lutDir, { recursive: true });
  if (o.preview) await mkdir(previewDir, { recursive: true });

  const official = new Map<string, Lut3D>();
  const skipped: ApplyColorResult["skipped"] = [];
  const groups = new Map<string, LutGroup>();

  for (const c of plan.clips) {
    c.lut = null;
    c.preview = null;
    if (!c.profile) {
      skipped.push({ clip: c.relPath, code: "unknown-profile", profile: null, reason: "profile unknown — set a camera or clip rule" });
      continue;
    }
    const profile = getProfile(c.profile);
    if (profile.support === "none" && plan.look === "none") continue; // standard footage, nothing to do
    if (profile.support === "official-lut" && !official.has(profile.id)) {
      const path = plan.officialLuts[profile.id];
      if (!path) {
        skipped.push({ clip: c.relPath, code: "needs-official-lut", profile: profile.id, reason: `${profile.name.en} needs the manufacturer's LUT: ${profile.officialLutHint?.en ?? ""}` });
        continue;
      }
      official.set(profile.id, await readCube(isAbsolute(path) ? path : resolve(workDir, path)));
    }
    const name = lutFileName(profile.id, c.range, plan.look);
    let g = groups.get(name);
    if (!g) {
      const lut = buildLut({ profileId: profile.id, lookId: plan.look, range: c.range, size: o.size ?? 65, officialLut: official.get(profile.id) });
      rejectLinkedOutput(join(lutDir, name));
      await writeCube(join(lutDir, name), lut);
      g = { lut: relative(workDir, join(lutDir, name)), profile: profile.id, range: c.range, look: plan.look, clips: [] };
      groups.set(name, g);
    }
    g.clips.push(c.relPath);
    c.lut = g.lut;
  }

  let previews = 0;
  if (o.preview) {
    const withLut = plan.clips.filter((c) => c.lut);
    let done = 0;
    await mapLimit(withLut, o.concurrency ?? 2, async (c) => {
      const clip = manifest.clips.find((m) => m.id === c.clipId);
      if (!clip) return;
      const at = clip.scenes?.[0]?.frames?.[0]?.time ?? clip.durationSec / 2;
      const out = join(previewDir, `${c.clipId}.jpg`);
      rejectLinkedOutput(out);
      // The LUT is passed by bare file name with cwd = lutDir, so no path ever needs filtergraph escaping.
      await run(
        tools.ffmpeg,
        ["-v", "error", "-y", "-ss", at.toFixed(3), "-i", clip.file, "-frames:v", "1", "-filter_complex", `[0:v]scale=640:-2,format=rgb24,split[a][b];[b]lut3d=file=${c.lut!.split(/[\\/]/).pop()}[c];[a][c]hstack`, "-q:v", "3", out],
        { cwd: lutDir },
      );
      c.preview = relative(workDir, out);
      previews++;
      emit({ type: "progress", stage: "color-preview", done: ++done, total: withLut.length, item: c.relPath });
    });
  }

  const updated = ColorPlanSchema.parse(plan);
  await writeFile(planPath, `${JSON.stringify(updated, null, 2)}\n`);
  return { plan: updated, groups: [...groups.values()], skipped, previews };
}
