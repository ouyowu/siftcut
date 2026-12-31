import { spawn, spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { defaultModelsDir, ALL_LABELS, createEditBrief, readCutPlan, tagContent, writeEditBrief, type ClipModel } from "@siftcut/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

// `siftcut go` as a user runs it: the real CLI, ffmpeg, and a stand-in for whisper.cpp that writes whisper's JSON.

const ROOT = join(import.meta.dirname, "../../..");

/** Writes `<base>.json` for every `-of <base>` (both ways SiftCut calls whisper), and logs its arguments. */
const FAKE_WHISPER = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_WHISPER_LOG, JSON.stringify(args) + "\\n");
const words = ["First,", "mount", "the", "camera", "on", "the", "tripod."];
const transcription = words.map((w, i) => ({ text: " " + w, offsets: { from: 500 + i * 300, to: 500 + i * 300 + 250 } }));
args.forEach((a, i) => { if (a === "-of") fs.writeFileSync(args[i + 1] + ".json", JSON.stringify({ transcription })); });
`;

describe("siftcut go", () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;
  let model: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-go-"));
    await mkdir(join(dir, "footage"));
    for (const f of ["clip17_takes_best.mp4", "clip1_2398.mp4"]) await copyFile(join(FOOTAGE_DIR, f), join(dir, "footage", f));
    const whisper = join(dir, "whisper");
    await writeFile(whisper, FAKE_WHISPER);
    await chmod(whisper, 0o755);
    model = join(dir, "model.bin");
    await writeFile(model, "not a model");
    // SIFTCUT_HOME keeps the footage folder clean, as users are told to.
    await mkdir(join(dir, "home"));
    env = { ...process.env, SIFTCUT_MODELS_DIR: defaultModelsDir(), SIFTCUT_WHISPER: whisper, FAKE_WHISPER_LOG: join(dir, "whisper.log"), SIFTCUT_HOME: join(dir, "home") };
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Runs go until the review page is up (then stops it) or the process ends; returns what it printed. */
  const go = (footage: string, input = "", extra: string[] = []) =>
    new Promise<{ out: string; code: number | null }>((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "go", footage, "--no-open", "--port", "4617", "--model", model, ...extra], { env });
      let out = "";
      const read = (b: Buffer) => {
        out += b.toString();
        if (out.includes("Review page: http")) child.kill();
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.stdin.end(input);
      child.on("close", (code) => resolve({ out, code }));
    });

  it("runs the whole first pass and ends on the review page", async () => {
    const footage = join(dir, "footage");
    const first = await go(footage);
    // No brief yet, and nobody to answer: it stops at the brief, having saved nothing.
    expect(first.out).toContain("[2/5] Edit brief");
    const prompt = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      'Object.defineProperty(process.stdin, "isTTY", { value:true }); await import("./packages/cli/src/index.ts")',
      "brief", footage, "--preset", "explainer"], { cwd: ROOT, env, encoding: "utf8", input: "\n" });
    expect(prompt.stdout).toContain("Ctrl+C");
    expect(first.out).toContain("--preset is required when not running interactively");
    expect(first.out).toContain("Replace each <…>, then run:");
    expect(first.out).toContain(`Fill in the brief first: siftcut brief ${JSON.stringify(footage)} --preset <id>`);
    expect.soft(first.out).toMatch(/--preset is required.*brief unchanged.*Recommended preset/i);
    const printedBrief = first.out.split("\n").find((l) => l.startsWith("siftcut brief "))!;
    const briefArgs = printedBrief.match(/^siftcut brief (".*?") --preset (\S+) --set topic="<value>" --set audience="<beginner\|[^"]*>" --yes$/)!;
    const filledBrief = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "brief", JSON.parse(briefArgs[1]!), "--preset", briefArgs[2]!, "--set", "topic=Tokyo trip", "--set", "audience=beginner", "--yes"], { cwd: ROOT, env, encoding: "utf8" });
    expect(filledBrief.status, filledBrief.stdout + filledBrief.stderr).toBe(0);
    expect.soft(first.out).toMatch(/scan saved.*no cut.*siftcut brief .*--yes/i);
    expect(first.out).not.toContain("[3/5]");
    expect(first.code).not.toBe(0);

    const projects = await readdir(join(dir, "home", "projects"));
    expect(projects).toHaveLength(1);
    const workDir = join(dir, "home", "projects", projects[0]!);
    // Fill in the brief, with a name in it, and run again.
    await writeEditBrief(join(workDir, "manifest.json"), createEditBrief("explainer", { topic: "Manfrotto tripods", audience: "beginner" }));
    const second = await go(footage);
    expect(second.out).toContain("Using the brief you filled in before");
    expect(second.out).toContain("[5/5] Review page");
    expect(second.out).toMatch(/spoken language en.*--language/);
    expect(second.out).toContain(join(workDir, "cut_plan.json"));
    expect(second.out).toContain("Review page: http://127.0.0.1:4617/");
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    expect(plan.segments.length).toBeGreaterThan(0);
    const calls = (await readFile(join(dir, "whisper.log"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as string[]);
    // The brief's answers are not whisper's prompt: a prompt made it drop "sorry" and restarts.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.some((a) => a.includes("--prompt"))).toBe(false);
    // Nothing was written into the footage folder.
    expect(existsSync(join(footage, ".siftcut"))).toBe(false);

    // Run again: everything is reused, and the plan (which may hold edits) is kept.
    await writeFile(join(workDir, "cut_plan.json"), JSON.stringify({ ...plan, segments: plan.segments.map((s, i) => (i ? s : { ...s, reason: "Edited by hand." })) }));
    const third = await go(footage);
    expect(third.out).toMatch(/0 transcribed, \d+ reused/);
    expect(third.out).toContain("Keeping your cut_plan.json");
    expect((await readCutPlan(join(workDir, "cut_plan.json"))).segments[0]!.reason).toBe("Edited by hand.");
  }, 180_000);

  it("refuses an unknown --look before any work, naming the ones there are", async () => {
    const run = await go(join(dir, "not-there"), "", ["--look", "nope"]);
    expect(run.code).not.toBe(0);
    expect(run.out).toMatch(/Unknown look "nope"\. Available looks: none, /);
    expect(run.out).not.toContain("[1/");
  });

  it.each([
    ["a wrong --pace", ["--music", "s.mp3", "--pace", "fast"], "--pace must be relaxed, standard or tight"],
    ["--pace with --like", ["--music", "s.mp3", "--pace", "tight", "--like", "film.mp4"], "--like and --pace cannot be used together"],
    ["--pace without --music", ["--pace", "tight"], "--pace needs --music"],
  ])("refuses %s before any work", async (_name, args, message) => {
    const run = await go(join(dir, "no-such-folder"), "", args);
    expect(run.code).not.toBe(0);
    expect(run.out).toContain(message);
    expect(run.out).not.toContain("[1/");
  });

  it("with --music, makes a montage and exports it", async () => {
    const footage = join(dir, "trip");
    await mkdir(footage);
    for (const f of ["clip1_2398.mp4", "clip2_2997.mp4", "clip17_takes_best.mp4"]) await copyFile(join(FOOTAGE_DIR, f), join(footage, f));
    // Tag with a stand-in for CLIP first; go then reuses the tags instead of downloading the model.
    execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "scan", footage], { env, stdio: "ignore" });
    const workDir = join(dir, "home", "projects", (await readdir(join(dir, "home", "projects"))).find((p) => p.startsWith("trip-"))!);
    const stand: ClipModel = {
      embedText: async (t) => t.map(() => new Float32Array(2)),
      probs: () => [],
      classify: async (paths) => paths.map(() => { const probs = new Float32Array(ALL_LABELS.length); probs[0] = 1; return { embedding: Float32Array.of(1, 0), probs: [probs, Float32Array.of(1, 0, 0)] }; }),
    };
    await tagContent(join(workDir, "manifest.json"), { model: stand });
    const song = join(dir, "song.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.9*sin(2*PI*(50+120*exp(-25*mod(t,0.5)))*t)*exp(-12*mod(t,0.5))':s=44100:d=65", "-ac", "1", "-c:a", "aac", song]);

    const run = await go(footage, "", ["--music", song, "--length", "8", "--look", "cinematic"]);
    expect(run.code, run.out).toBe(0);
    for (const n of [1, 2, 3, 4, 5, 6]) expect(run.out).toContain(`[${n}/6]`);
    expect(run.out).not.toContain("Edit brief");
    expect(run.out).toMatch(/Beta.*Experimental/);
    expect(run.out).toMatch(/Beat data.*Cut plan unchanged/);
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    expect(plan.kind).toBe("montage");
    expect(plan.totalDurationSec).toBeGreaterThan(7);
    expect(plan.totalDurationSec).toBeLessThanOrEqual(8.001);
    expect(JSON.parse(await readFile(join(workDir, "color.json"), "utf8")).look).toBe("cinematic");
    const exported = await readdir(join(workDir, "export"));
    for (const f of ["timeline.fcpxml", "timeline.otio", "timeline.xml", "preview.mp4"]) expect(exported).toContain(f);
    expect(existsSync(join(footage, ".siftcut"))).toBe(false);
    // The preflight passed (go ended with 0), and `check` says the same of the plan and looks at the preview it finds.
    expect(run.out).toContain("preflight: pass (exit code 0)");
    const check = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "check", footage], { env, encoding: "utf8" });
    expect(check.status, check.stdout + check.stderr).toBe(0);
    expect(check.stdout).toContain("preflight: pass (exit code 0)");
    expect(check.stdout).toContain(`verify stills: ${join(workDir, "export", "verify-stills.jpg")}`);
    expect(check.stdout).toContain("Decoding: every video frame decoded.");
    expect(check.stdout).toContain("do not replace watching and listening");
    expect(existsSync(join(workDir, "export", "verify-stills.jpg"))).toBe(true);
    expect(JSON.parse(await readFile(join(workDir, "export", "preflight.json"), "utf8"))).toMatchObject({ status: "pass", exitCode: 0 });
    // A plan that is not bound: exit code 2 from `plan --check`, with the gap named.
    const draft = join(workDir, "cut_plan.draft.json");
    await writeFile(draft, JSON.stringify({ ...plan, segments: plan.segments.map((s, i) => (i ? s : { ...s, reason: "TODO" })) }));
    const checked = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "plan", footage, "--check", "--plan", draft], { env, encoding: "utf8" });
    expect(checked.status, checked.stdout + checked.stderr).toBe(2);
    expect(checked.stdout).toContain("segments[0]: the reason is \"TODO\": say why it is there  [placeholder_reason]");
    expect(checked.stdout).toContain("preflight: draft (exit code 2): 1 gap open in cut_plan.draft.json");

    // Again: the cut (which may hold edits) is kept.
    const again = await go(footage, "", ["--music", song]);
    expect(again.out).toContain("Keeping the previous cut.");
    expect(again.out).not.toContain("--music");
    const paced = await go(footage, "", ["--music", song, "--pace", "tight"]);
    expect(paced.out).toContain("not used this time: --pace tight");
    expect(paced.out).toMatch(/siftcut montage .* --force --pace tight/);
    // Kept, and short of the 60 s it was made for: another length is asked for, and only that one is named.
    await writeFile(join(workDir, "cut_plan.json"), JSON.stringify({ ...plan, targetDurationSec: 60 }));
    const same = await go(footage, "", ["--music", song, "--length", "60"]);
    expect(same.out).toContain("you asked for 60 s");
    expect(same.out).not.toContain("not used this time");
    expect(same.out).toContain("--force --length 60");
    const changedLength = await go(footage, "", ["--music", song, "--length", "20"]);
    const tail = changedLength.out.trim().split("\n").slice(-4).join("\n");
    expect(tail).toContain("not used this time: --length 20");
    expect(tail).not.toContain("60 s");
    expect(tail).toContain("[short_of_target]");
    expect(tail).not.toContain("--music");
    expect(tail).toContain("--force --length 20");
    const recutLine = changedLength.out.split("\n").find((l) => l.includes("siftcut montage "))!;
    const folder = JSON.parse(recutLine.match(/siftcut montage (".*?") --force/)![1]!);
    const recut = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "montage", folder, "--force", "--length", "20"], { cwd: ROOT, env, encoding: "utf8" });
    expect([0, 2], recut.stdout + recut.stderr).toContain(recut.status);
    const exportedAgain = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "export", folder], { cwd: ROOT, env, encoding: "utf8" });
    expect([0, 2], exportedAgain.stdout + exportedAgain.stderr).toContain(exportedAgain.status);
    await rm(join(workDir, "cut_plan.json"));
    const short = await go(footage, "", ["--music", song, "--length", "60"]);
    expect(short.code, short.out).toBe(2);
    expect(short.out).toContain("Export will continue");
    expect(short.out).toContain("Your cut is ready:");
    expect(short.out).toContain("Watch ");
    expect(short.out).not.toContain("Draft written (exit code 2)");
  }, 240_000);

  it("doctor says when the folder in SIFTCUT_HOME is not there, before any work starts", async () => {
    const doctor = (home: string) => spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "doctor"], { env: { ...env, SIFTCUT_HOME: home }, encoding: "utf8" });
    expect(doctor(join(dir, "home"))).toMatchObject({ status: 0 });
    const missing = doctor(join(dir, "unplugged"));
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain("create the folder first");
    expect(existsSync(join(dir, "unplugged"))).toBe(false);
  });

  it("doctor --lang zh says the same in Chinese, with the same exit codes", () => {
    const doctor = (more: Record<string, string>) => spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "doctor", "--lang", "zh"], { env: { ...env, ...more }, encoding: "utf8" });
    const fine = doctor({ SIFTCUT_HOME: join(dir, "home") });
    expect(fine.status, fine.stderr).toBe(0);
    expect(fine.stdout).toContain(`模型：`);
    expect(fine.stdout).toContain(`分析：${join(dir, "home")}/projects/`);
    expect(doctor({ SIFTCUT_HOME: "" }).stdout).toContain("设置 SIFTCUT_HOME");
    const missing = doctor({ SIFTCUT_FFMPEG: join(dir, "no-ffmpeg") });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toMatch(/^缺少 +ffmpeg/m);
    expect(missing.stdout).not.toContain("MISSING");
  });
});

it("describes the playlist default and current selects preset", () => {
  const cli = (...args: string[]) => execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), ...args], { encoding: "utf8" });
  expect.soft(cli("montage", "--help")).toMatch(/all the songs/);
  expect(cli("presets", "selects")).not.toContain("Until visual analysis lands");
});
