import * as exec from "../src/util/exec.ts";
import { writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { parseWhisperWords, hearParts, runWhisper, whisperArgs } from "../src/transcribe/whisper.ts";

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

it.each(["（笑）今天出发（掌声）", "[笑]今天出发[掌声]", "(laugh)今天出发(music)"])("keeps speech between tags in %s", (text) => {
  expect(parseWhisperWords({ transcription: [{ text, offsets: { from: 0, to: 2000 } }] })[0]?.text).toBe("今天出发");
});

it("drops a subtitle credit whisper made up, not a sentence that talks about subtitles", () => {
  const heard = (text: string) => parseWhisperWords({ transcription: [{ text, offsets: { from: 0, to: 2000 } }] }).map((w) => w.text);
  expect.soft(heard("今天教大家做中文字幕：第一步打开达芬奇")).toEqual(["今天教大家做中文字幕：第一步打开达芬奇"]);
  expect.soft(heard("这一期的字幕: 我自己打的")).toEqual(["这一期的字幕: 我自己打的"]);
  for (const made of ["中文字幕:CM 李宗盛", "字幕:CM", "中文字幕：王宏", " 字幕: 李宗盛"]) expect.soft(heard(made), made).toEqual([]);
});

it("skips empty batches, passes vocabulary and removes invented words from parts", async () => {
  const audio = { samples: new Float32Array(16000), sampleRate: 16000 };
  const opts = { modelPath: "test", language: "zh", vocabulary: "浪中岛" };
  const tools = { whisper: "parts" };
  const calls = vi.spyOn(exec, "run").mockImplementation(async (_, args) => {
    if (_ === "parts" && args.includes("-of")) await writeFile(args[args.indexOf("-of") + 1] + ".json", JSON.stringify({
      transcription: [{ text: "[BLANK_AUDIO]" }, { text: "字幕:CM" }, { text: "出发" }],
    }));
    return { code: 0, stdout: "", stderr: "" };
  });
  try {
    expect(await hearParts(audio, [], tools, opts)).toEqual([]);
    expect.soft(calls).not.toHaveBeenCalled();
    expect.soft(await hearParts(audio, [{ start: 0, end: 1 }], tools, opts)).toEqual(["出发"]);
    expect(calls.mock.calls.at(-1)![1]).toEqual(expect.arrayContaining(["--prompt", "浪中岛"]));
    await expect(runWhisper("in.wav", { whisper: "true" }, opts)).rejects.toThrow(/whisper.*JSON/i);
  } finally {
    calls.mockRestore();
  }
});
