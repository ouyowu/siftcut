import * as exec from "../src/util/exec.ts";
import { writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { runWhisper, whisperArgs } from "../src/transcribe/whisper.ts";

describe("whisperArgs", () => {
  const o = { modelPath: "m.bin", language: "en", threads: 2 };
  it("retries a ggml backend buffer failure on CPU and remembers the working mode", async () => {
    const calls = vi.spyOn(exec, "run").mockImplementation(async (cmd, args) => {
      if (!args.includes("-ng")) throw new exec.ExecError(cmd, args, { code: -1, stdout: "", stderr: "ggml-backend.cpp:346: GGML_ASSERT(buffer) failed" });
      await writeFile(args[args.indexOf("-of") + 1] + ".json", '{"transcription":[]}');
      return { code: 0, stdout: "", stderr: "" };
    });
    try {
      await runWhisper("in.wav", { whisper: "test-whisper" }, { ...o, threads: undefined, defaultThreads: 18 });
      await runWhisper("in.wav", { whisper: "test-whisper" }, o);
      expect(calls.mock.calls.map(([, args]) => args[args.indexOf("-t") + 1])).toEqual(["18", "4", "2"]);
    } finally {
      calls.mockRestore();
    }
  });

  it("asks for one JSON segment per word", () => {
    const a = whisperArgs("in.wav", "out", o);
    expect(a).toEqual(expect.arrayContaining(["-ml", "1", "-sow", "-oj"]));
    expect(a).not.toContain("--prompt");
  });
  it("passes the vocabulary as whisper's initial prompt, as one argument", () => {
    const a = whisperArgs("in.wav", "out", { ...o, vocabulary: "  DaVinci Resolve, Osmo Pocket 3; Mia's  " });
    expect(a.slice(-2)).toEqual(["--prompt", "DaVinci Resolve, Osmo Pocket 3; Mia's"]);
  });
  it("ignores a blank vocabulary", () => {
    expect(whisperArgs("in.wav", "out", { ...o, vocabulary: "   " })).not.toContain("--prompt");
  });
});
