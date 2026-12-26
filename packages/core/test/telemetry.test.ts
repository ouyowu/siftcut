import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// "Nothing is uploaded": onnxruntime sends usage data unless told not to before it loads.

const CORE = join(import.meta.dirname, "..");
const files = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).map(String);

describe("onnxruntime's telemetry", () => {
  it("is off before every place that loads it", () => {
    const loads = files(join(CORE, "src")).filter((f) => f.endsWith(".ts")).map((f) => ({ f, s: readFileSync(join(CORE, "src", f), "utf8") }))
      .filter(({ s }) => /import\((pkg|"onnxruntime-node"|"@huggingface\/transformers")\)/.test(s));
    expect(loads.map((l) => l.f).sort()).toEqual([join("content", "clip.ts"), join("content", "reframe.ts"), join("content", "upright.ts"), join("music", "beats.ts"), join("transcribe", "voice.ts")]);
    for (const { f, s } of loads) expect(s.indexOf("disableOnnxTelemetry();"), f).toBeGreaterThan(-1);
    for (const { f, s } of loads) expect(s.indexOf("disableOnnxTelemetry();"), f).toBeLessThan(s.search(/import\((pkg|"onnxruntime-node"|"@huggingface\/transformers")\)/));
  });

  it("leaves no device id behind once it is off", () => {
    const home = mkdtempSync(join(tmpdir(), "siftcut-ort-"));
    try {
      const load = `import { disableOnnxTelemetry } from ${JSON.stringify(join(CORE, "src/util/onnx.ts"))}; disableOnnxTelemetry(); const o = await import("onnxruntime-node"); await o.InferenceSession.create(new Uint8Array(4)).catch(() => {});`;
      execFileSync(process.execPath, ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, "--input-type=module", "-e", load], { cwd: CORE, env: { ...process.env, HOME: home, XDG_CACHE_HOME: "", ORT_DISABLE_TELEMETRY: "" } });
      expect(files(home).filter((f) => /onnx|deviceid|microsoft/i.test(f))).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});
