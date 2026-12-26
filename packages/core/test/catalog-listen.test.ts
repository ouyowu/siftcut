import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";
import { makeCatalog } from "../src/series/index.ts";

vi.mock("../src/transcribe/models.ts", async (original) => ({
  ...await original<typeof import("../src/transcribe/models.ts")>(), ensureModel: async () => "mock",
}));
vi.mock("../src/transcribe/voice.ts", async (original) => ({
  ...await original<typeof import("../src/transcribe/voice.ts")>(), loadVoice: async () => () => [], voiceSec: () => 5,
}));
vi.mock("../src/transcribe/whisper.ts", async (original) => ({
  ...await original<typeof import("../src/transcribe/whisper.ts")>(),
  runWhisper: async () => Array.from({ length: 30 }, (_, i) => ({ text: "出发", start: i, end: i + 1 })),
}));

it("drops a repeated word spread over many opening tokens before truncation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "listen-"));
  try {
    vi.stubEnv("SIFTCUT_HOME", dir);
    const trip = join(dir, "trip");
    await mkdir(trip);
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(trip, "one.mp4"));
    const { catalog } = await makeCatalog(trip, { language: "zh" });
    expect(catalog.clips[0]!.opening).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true });
  }
});
