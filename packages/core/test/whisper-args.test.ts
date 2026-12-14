import { describe, expect, it } from "vitest";
import { whisperArgs } from "../src/transcribe/whisper.ts";

describe("whisperArgs", () => {
  const o = { modelPath: "m.bin", language: "en", threads: 2 };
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
