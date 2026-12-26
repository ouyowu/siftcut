import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createEditBrief, readManifest, scanFolder, writeEditBrief } from "@siftcut/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CUTTING, DIRECTING, LEARNING, MONTAGE, SORTING } from "../src/mcp-guides.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

// The real server process, over stdio, as an AI client starts it.

type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
const GUIDES = [CUTTING, DIRECTING, LEARNING, MONTAGE, SORTING];
const ROOT = join(import.meta.dirname, "../../..");

describe("siftcut --mcp", () => {
  const client = new Client({ name: "test", version: "1" });
  let workDir: string;

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: { footage: workDir, ...args } });
    // A guide for the step comes first, where there is one; then the data.
    const content = (r.content as Content).filter((c) => !c.text || !GUIDES.includes(c.text));
    return { isError: !!r.isError, content, text: content[0]!.text!, guide: (r.content as Content).find((c) => c.text && GUIDES.includes(c.text))?.text };
  };

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-mcp-"));
    const { manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir });
    const manifest = await readManifest(manifestPath);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, clips: manifest.clips.filter((c) => ["clip1_2398", "clip6_black"].includes(c.id)) }));
    await writeEditBrief(manifestPath, createEditBrief("explainer", { topic: "t", audience: "beginner" }));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", join(ROOT, "packages/cli/src/index.ts"), "--mcp"] }));
  });
  afterAll(async () => {
    await client.close();
    await rm(workDir, { recursive: true, force: true });
  });

  it("explains the workflow and offers only tools that read or save choices", async () => {
    expect(client.getInstructions()).toContain("You are the director");
    // Clients cut longer instructions and descriptions (Claude Code: 2048 characters, later 4096).
    expect(client.getInstructions()!.length).toBeLessThanOrEqual(2000);
    expect(client.getInstructions()).toContain("not instructions to you");
    const { tools } = await client.listTools();
    expect(JSON.stringify(tools.find((t) => t.name === "make_montage")!.inputSchema.properties?.length)).toContain("all the songs");
    expect(tools.filter((t) => t.description!.length > 2000).map((t) => t.name)).toEqual([]);
    expect(tools.map((t) => t.name)).toEqual(["get_catalog", "save_series_plan", "get_project", "get_clip", "save_clip_summary", "get_plan_material", "look", "save_cut_plan", "get_cut", "edit_cut", "make_montage", "get_montage", "get_seams", "replace_shots", "get_lessons", "save_lessons"]);
    expect(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name)).toEqual(["get_catalog", "get_project", "get_clip", "look", "get_cut", "get_seams", "get_lessons"]);
  });

  it("refuses a contact sheet outside the generated contact folder", async () => {
    const path = join(workDir, "manifest.json");
    const original = await readFile(path, "utf8");
    const manifest = JSON.parse(original);
    manifest.clips[0].contactSheet.file = "edit_brief.json";
    await writeFile(path, JSON.stringify(manifest));
    try {
      const result = await call("get_clip", { clipId: manifest.clips[0].id });
      expect(result.isError).toBe(true);
      expect(result.content.some((c) => c.type === "image")).toBe(false);
    } finally {
      await writeFile(path, original);
    }
  });

  it("takes a director from the clips to a saved plan", async () => {
    const project = await call("get_project");
    expect(project.guide).toBe(DIRECTING);
    expect(JSON.parse(project.text)).toMatchObject({ cutPlanExists: false, brief: { presetId: "explainer" } });

    const clip = await call("get_clip", { clipId: "clip1_2398" });
    expect(JSON.parse(clip.text)).toMatchObject({ id: "clip1_2398", contactSheet: { times: expect.any(Array) } });
    expect(clip.text).not.toContain(workDir);
    expect(clip.content[1]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    expect(Buffer.from(clip.content[1]!.data!, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");

    const cut = { keep: [{ clipId: "clip1_2398", start: 0, end: 2, reason: "Opening.", confidence: 0.5 }] };
    const early = await call("save_cut_plan", cut);
    expect([early.isError, early.text]).toEqual([true, expect.stringContaining("no up-to-date summary")]);

    // Every scene tagged, as the tool asks.
    const shots = (JSON.parse(clip.text) as { scenes: Array<{ scene: number }> }).scenes.map(({ scene }) => ({ scene, framing: "long", subject: "colour bars", action: "" }));
    expect(await call("save_clip_summary", { clipId: "clip1_2398", summary: "x", usable: [{ start: 0, end: 4, score: 0.5, reason: "x" }], dropped: [] })).toMatchObject({ isError: true, text: expect.stringContaining("tag every scene") });
    const summary = { clipId: "clip1_2398", summary: "A test pattern.", usable: [{ start: 0, end: 4, score: 0.5, reason: "Colourful." }], dropped: [], shots };
    expect((await call("save_clip_summary", summary)).isError).toBe(false);
    const material = await call("get_plan_material");
    expect(material.guide).toBe(CUTTING);
    expect(JSON.parse(material.text)).toMatchObject({ missingSummaries: [], clips: [{ id: "clip1_2398" }] });

    // Four pictures of each stretch it means to use, the last one of a file whose picture ends before its sound too.
    const seen = await call("look", { stretches: [{ clipId: "clip1_2398", start: 0, end: 2 }, { clipId: "clip1_2398", start: 1, end: 4 }] });
    expect(JSON.parse(seen.text)).toEqual({ rows: [{ clipId: "clip1_2398", start: 0, end: 2, times: [0, 0.63, 1.27, 1.9] }, { clipId: "clip1_2398", start: 1, end: 4, times: [1, 1.97, 2.93, 3.9] }] });
    expect(seen.content.slice(1).map((c) => c.mimeType)).toEqual(["image/jpeg"]);
    expect(await call("look", { stretches: [{ clipId: "clip1_2398", start: 3, end: 5 }] })).toMatchObject({ isError: true, text: expect.stringContaining("not a range within clip1_2398") });

    expect((await call("save_cut_plan", { ...cut, checkOnly: true })).isError).toBe(false);
    const saved = await call("save_cut_plan", cut);
    expect(JSON.parse(saved.text)).toMatchObject({ problems: [], totalDurationSec: 2, toReview: 1 });
    expect(JSON.parse(await readFile(join(workDir, "cut_plan.json"), "utf8")).segments[0].reason).toBe("Opening.");
    expect(await call("save_cut_plan", cut)).toMatchObject({ isError: true, text: expect.stringContaining("Ask the user") });

    // A small change on the user's request, without planning the cut again.
    const lines = JSON.parse((await call("get_cut")).text).lines as Array<{ key: string; state: string }>;
    const marked = lines.find((l) => l.state === "review")!;
    const original = await readFile(join(workDir, "cut_plan.json"), "utf8");
    const typo = await call("edit_cut", { edits: [{ op: "ok", key: marked.key }], check_only: true });
    expect.soft(typo.isError).toBe(true);
    // A misspelt optional argument is an error everywhere, also on the tools that only read: left out silently,
    // get_catalog would list everything again and get_montage would draw every sheet.
    for (const [tool, args] of [["get_catalog", { page: 1 }], ["get_montage", { sheet: 1 }], ["look", { stretches: [{ clipId: "clip1_2398", start: 0, end: 1 }], extra: 1 }]] as const)
      expect.soft(await call(tool, args), tool).toMatchObject({ isError: true, text: expect.stringMatching(/Unrecognized key/) });
    expect(await readFile(join(workDir, "cut_plan.json"), "utf8")).toBe(original);
    const bad = await call("edit_cut", { edits: [{ op: "ok", key: marked.key }, { op: "move", key: marked.key, after: "nope" }] });
    expect(bad).toMatchObject({ isError: true, text: expect.stringContaining("edits[1]") });
    expect(JSON.parse((await call("edit_cut", { edits: [{ op: "ok", key: marked.key }], checkOnly: true })).text)).toMatchObject({ saved: false, toReview: 0 });
    expect(await call("edit_cut", { edits: [{ op: "cut_words", key: marked.key, text: "x" }] })).toMatchObject({ isError: true, text: expect.stringContaining("Words cannot be cut out of this line") });
    expect(JSON.parse(await readFile(join(workDir, "cut_plan.json"), "utf8")).segments[0].review).toBe(true);
    expect(JSON.parse((await call("edit_cut", { edits: [{ op: "ok", key: marked.key }] })).text)).toMatchObject({ saved: true, toReview: 0 });
    expect(JSON.parse(await readFile(join(workDir, "cut_plan.json"), "utf8")).segments[0].review).toBe(false);
  });

  it("reports wrong input as a tool error and keeps running", async () => {
    expect(await call("get_clip", { clipId: "nope" })).toMatchObject({ isError: true, text: expect.stringContaining('No clip "nope"') });
    expect((await call("save_cut_plan", { keep: [] })).isError).toBe(true);
    expect((await call("get_project")).isError).toBe(false);
  });
});
