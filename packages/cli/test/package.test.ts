import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The installable package (`pnpm build:npm` → dist/npm): one file that runs without this repo, and what it reads.

const ROOT = join(import.meta.dirname, "../../..");
const OUT = join(ROOT, "dist", "npm");

describe("npm package", () => {
  it("builds one runnable file with the review page beside it", () => {
    execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "scripts/build-npm.ts")], { stdio: "pipe" });
    const pkg = JSON.parse(readFileSync(join(OUT, "package.json"), "utf8")) as { name: string; bin: Record<string, string>; files: string[] };
    expect(pkg.name).toBe("siftcut");
    for (const f of pkg.files) expect(existsSync(join(OUT, f)), f).toBe(true);
    const bin = join(OUT, pkg.bin.siftcut!);
    expect(readFileSync(bin, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
    // Run by plain node from another folder: nothing may come from the repo or tsx.
    const help = execFileSync(process.execPath, [bin, "--help"], { cwd: "/", encoding: "utf8" });
    for (const command of ["go", "scan", "transcribe", "brief", "plan", "review", "export", "color"]) expect(help).toContain(`  ${command} `);
  }, 120_000);
});
