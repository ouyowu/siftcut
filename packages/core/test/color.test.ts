import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile, symlink, readFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CURVES,
  CURVE_BREAKS,
  GAMUTS,
  INPUT_PROFILES,
  LOG_LOOK_THRESHOLDS,
  LOOKS,
  applyColor,
  applyLook,
  buildEncodeLut,
  buildLut,
  cameraLooksLog,
  compareLuts,
  detectColor,
  formatCube,
  getLook,
  hdrToRec709,
  hlgSceneToRec709,
  looksLikeLog,
  makeDisplayTransform,
  parseCube,
  profileFromMetadata,
  readColorPlan,
  readCube,
  parseDjiMeta,
  profileFromDji,
  profileFromDjiTag,
  isBeforeDjiMeta,
  readSonyMeta,
  rec709ToHdr,
  rec709ToHlgScene,
  rgbToXyz,
  sampleLut,
  toRec709,
  writeCube,
  type CurveId,
  type GamutId,
} from "../src/color/index.ts";
import { scanFolder } from "../src/scan.ts";

const close = (a: number, b: number, tol: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(tol);

describe("transfer curves", () => {
  const ids = Object.keys(CURVES) as CurveId[];

  it.each(ids)("%s round-trips encode → decode", (id) => {
    const c = CURVES[id];
    for (const x of [0.001, 0.01, 0.05, 0.18, 0.5, 1, 4, 12]) close(c.decode(c.encode(x)), x, Math.max(1e-6, x * 1e-6));
  });

  it.each(ids)("%s is increasing", (id) => {
    const c = CURVES[id];
    let prev = -Infinity;
    for (let x = 0.0005; x < 16; x *= 1.15) {
      const y = c.encode(x);
      expect(y).toBeGreaterThan(prev);
      prev = y;
    }
  });

  // Published constants are rounded, so some curves step by ~0.1 of a 10-bit code value at the joint.
  it.each(ids.filter((id) => CURVE_BREAKS[id]))("%s is continuous at its breakpoints (within half a 10-bit code value)", (id) => {
    const c = CURVES[id];
    for (const b of CURVE_BREAKS[id]!) close(c.encode(b - 1e-9), c.encode(b + 1e-9), 0.5 / 1023);
  });

  it.each(ids.filter((id) => CURVES[id].midGray !== undefined))("%s puts 18%% grey where the manufacturer says", (id) => {
    close(CURVES[id].encode(0.18), CURVES[id].midGray!, 0.001);
  });

  it("puts HLG reference white at 75%", () => close(CURVES.hlg.encode(1), 0.75, 1e-9));
});

describe("gamuts", () => {
  it("derives the standard Rec.709 luma row", () => {
    const m = rgbToXyz(GAMUTS.rec709);
    [0.2126, 0.7152, 0.0722].forEach((v, i) => close(m[3 + i]!, v, 1e-3));
  });
  it.each(Object.keys(GAMUTS) as GamutId[])("%s maps white to white in Rec.709", (id) => {
    const m = toRec709(id);
    for (let r = 0; r < 3; r++) close(m[r * 3]! + m[r * 3 + 1]! + m[r * 3 + 2]!, 1, 1e-6);
  });
  it("is the identity from Rec.709 to Rec.709", () => {
    toRec709("rec709").forEach((v, i) => close(v, [1, 0, 0, 0, 1, 0, 0, 0, 1][i]!, 1e-9));
  });
});

describe("display transform", () => {
  const d = makeDisplayTransform();
  it("puts 18% grey at 42% and inverts", () => {
    close(d.forward(0.18), 0.42, 1e-6);
    for (const x of [0.01, 0.18, 1, 3]) close(d.inverse(d.forward(x)), x, x * 1e-4);
  });
  it("rolls highlights off below 1 and is monotonic", () => {
    let prev = -1;
    for (let x = 0; x < 20; x += 0.05) {
      const y = d.forward(x);
      expect(y).toBeGreaterThanOrEqual(prev);
      expect(y).toBeLessThanOrEqual(1);
      prev = y;
    }
  });
});

describe("HLG scene light", () => {
  it("keeps greys neutral and increasing, black to peak, with nothing clipped early", () => {
    let prev = -1;
    for (let v = 0; v <= 1.0001; v += 0.02) {
      const [r, g, b] = hlgSceneToRec709([v, v, v]);
      close(r, g, 1e-3);
      close(b, g, 1e-3);
      expect(g).toBeGreaterThanOrEqual(prev - 1e-9);
      if (v < 0.95) expect(g).toBeLessThan(0.999);
      prev = g;
    }
    close(prev, 1, 1e-6);
  });

  it("is brighter in the midtones than Method A", () => {
    for (const v of [0.38, 0.5, 0.65]) expect(hlgSceneToRec709([v, v, v])[1]).toBeGreaterThan(hdrToRec709("hlg", [v, v, v])[1] + 0.05);
  });

  it("rec709ToHlgScene is its inverse", () => {
    for (const c of [[0.2, 0.4, 0.6], [0.7, 0.45, 0.35], [0.42, 0.42, 0.42], [0.1, 0.12, 0.08], [0.95, 0.93, 0.9]] as const)
      hlgSceneToRec709(rec709ToHlgScene([...c])).forEach((v, i) => close(v, c[i]!, 1e-5));
  });

  it("is the default for HLG; graded HLG and PQ use Method A", () => {
    const v: [number, number, number] = [0.66, 0.5, 0.4];
    const at = (profileId: string) => sampleLut(buildLut({ profileId, size: 65 }), v);
    at("hlg").forEach((x, i) => close(x, hlgSceneToRec709(v)[i]!, 0.005));
    at("hlg-graded").forEach((x, i) => close(x, hdrToRec709("hlg", v)[i]!, 0.005));
    at("pq").forEach((x, i) => close(x, hdrToRec709("pq", v)[i]!, 0.005));
  });
});

describe("HDR conversion (BT.2446 Method A)", () => {
  it.each(["hlg", "pq"] as const)("%s keeps greys neutral and increasing, black to peak", (curve) => {
    let prev = -1;
    for (let v = 0; v <= 1.0001; v += 0.02) {
      const [r, g, b] = hdrToRec709(curve, [v, v, v]);
      close(r, g, 1e-3);
      close(b, g, 1e-3);
      expect(g).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = g;
    }
    close(hdrToRec709(curve, [0, 0, 0])[1], 0, 1e-9);
    close(hdrToRec709(curve, [1, 1, 1])[1], 1, 1e-3);
  });

  it("keeps highlights apart: 75% → 100% HLG spans at least a quarter of the SDR range", () => {
    expect(hdrToRec709("hlg", [1, 1, 1])[1] - hdrToRec709("hlg", [0.75, 0.75, 0.75])[1]).toBeGreaterThan(0.25);
  });

  it.each(["hlg", "pq"] as const)("%s: rec709ToHdr is its inverse", (curve) => {
    for (const c of [[0.2, 0.4, 0.6], [0.7, 0.45, 0.35], [0.42, 0.42, 0.42], [0.1, 0.12, 0.08], [0.95, 0.93, 0.9]] as const)
      hdrToRec709(curve, rec709ToHdr(curve, [...c])).forEach((v, i) => close(v, c[i]!, 1e-6));
  });
});

describe("looks", () => {
  it("'none' changes nothing", () => {
    for (const c of [[0, 0, 0], [0.2, 0.5, 0.9], [1, 1, 1]] as const) expect(applyLook(c, getLook("none").params)).toEqual([...c]);
  });
  it.each(LOOKS.map((l) => [l.id, l] as const))("%s keeps a grey ramp in range and in order", (_, l) => {
    let prev = -1;
    for (let v = 0; v <= 1.0001; v += 0.02) {
      const out = applyLook([v, v, v], l.params);
      const y = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
      for (const c of out) {
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(1);
      }
      expect(y).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = y;
    }
  });
  it("cinematic pushes shadows teal and highlights orange", () => {
    const p = getLook("cinematic").params;
    const sh = applyLook([0.15, 0.15, 0.15], p);
    const hi = applyLook([0.8, 0.8, 0.8], p);
    expect(sh[2]).toBeGreaterThan(sh[0]);
    expect(hi[0]).toBeGreaterThan(hi[2]);
  });
});

describe("LUTs", () => {
  it("standard footage with no look is the identity", () => {
    const lut = buildLut({ profileId: "rec709", size: 9 });
    for (const c of [[0.1, 0.5, 0.9], [0.33, 0.66, 0.2]] as const) sampleLut(lut, c).forEach((v, i) => close(v, c[i]!, 1e-6));
  });

  it.each(["0 bad 1", "0 1e99 1", "0 1 2 3"])("rejects a malformed LUT row %s", (row) => {
    expect(() => parseCube("LUT_3D_SIZE 2\n" + "0 0 0\n".repeat(7) + row)).toThrow(/cube/i);
  });

  it("writes and parses .cube", () => {
    const lut = buildLut({ profileId: "sony-slog3-sgamut3cine", lookId: "cinematic", size: 9 });
    const back = parseCube(formatCube(lut));
    expect(back.size).toBe(9);
    expect(compareLuts(lut, back).max).toBeLessThan(1e-5);
    expect(() => parseCube("LUT_1D_SIZE 2\n0 0 0\n1 1 1\n")).toThrow(/1D/);
  });

  it("maps S-Log3 18% grey (legal range) to neutral 42%", () => {
    const v = (420 - 64) / 876;
    sampleLut(buildLut({ profileId: "sony-slog3-sgamut3cine", size: 65 }), [v, v, v]).forEach((x) => close(x, 0.42, 0.005));
  });

  it.each(INPUT_PROFILES.filter((p) => p.support === "formula").map((p) => p.id))("%s: encode then decode returns ordinary colours", (id) => {
    const enc = buildEncodeLut(id, { size: 33 });
    const dec = buildLut({ profileId: id, size: 33 });
    for (const c of [[0.2, 0.4, 0.6], [0.7, 0.45, 0.35], [0.42, 0.42, 0.42], [0.1, 0.12, 0.08], [0.85, 0.8, 0.7]] as const)
      sampleLut(dec, sampleLut(enc, c)).forEach((v, i) => close(v, c[i]!, 0.02));
  });

  it("needs the manufacturer's LUT for profiles without a formula, then composes the look on top", () => {
    expect(() => buildLut({ profileId: "dji-dlog-m" })).toThrow(/manufacturer/);
    const official = buildLut({ profileId: "rec709", size: 9 });
    const withLook = buildLut({ profileId: "dji-dlog-m", lookId: "bleach-bypass", officialLut: official, size: 9 });
    expect(compareLuts(withLook, buildLut({ profileId: "rec709", lookId: "bleach-bypass", size: 9 })).max).toBeLessThan(1e-5);
  });
});

describe("metadata", () => {
  it("reads the profile from Sony and stream metadata", () => {
    const stream = { range: "legal" as const, transfer: null, primaries: null, camera: null };
    expect(profileFromMetadata(stream, { gamma: "s-log3-cine", primaries: null, model: null })?.profile).toBe("sony-slog3-sgamut3cine");
    expect(profileFromMetadata(stream, { gamma: "s-log3", primaries: "S-Gamut3/SGamut3", model: null })?.profile).toBe("sony-slog3-sgamut3");
    expect(profileFromMetadata(stream, { gamma: "s-log2", primaries: null, model: null })?.profile).toBe("sony-slog2");
    expect(profileFromMetadata({ ...stream, transfer: "arib-std-b67" }, null)?.profile).toBe("hlg");
    expect(profileFromMetadata({ ...stream, transfer: "smpte2084" }, null)?.profile).toBe("pq");
    expect(profileFromMetadata(stream, null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// End to end with ffmpeg: synthetic S-Log3, HLG and standard clips.
// ---------------------------------------------------------------------------

const SONY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<NonRealTimeMeta><Device manufacturer="Sony" modelName="ILCE-7SM3"/>
<AcquisitionRecord><Group name="CameraUnitMetadataSet">
<Item name="CaptureGammaEquation" value="s-log3-cine"/><Item name="CaptureColorPrimaries" value="S-Gamut3.Cine/SGamut3Cine"/>
</Group></AcquisitionRecord></NonRealTimeMeta>`;

// testsrc2 is all pure primaries at full level, which no camera records; tone it down to ordinary colours.
const NATURAL = "testsrc2=size=320x180:rate=25:duration=3,eq=saturation=0.6,format=rgb24,lutrgb=r=val*0.82+20:g=val*0.82+20:b=val*0.82+20";
const ENC = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p"];

function frame(cwd: string, args: string[]): Buffer {
  return execFileSync("ffmpeg", ["-v", "error", ...args, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { cwd });
}
const meanDiff = (a: Buffer, b: Buffer) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;

describe("DJI colour mode", () => {
  /** The first packet of a DJI "djmd" track, cut down to the fields read; `mode` undefined leaves out field 2.4. */
  const packet = (proto: string, mode?: number[]) => {
    const msg = (no: number, body: Buffer) => Buffer.concat([Buffer.from([no * 8 + 2, body.length]), body]);
    const header = msg(1, msg(1, Buffer.concat([msg(1, Buffer.from(proto)), msg(10, Buffer.from("DJI OsmoPocket3"))])));
    const video = msg(3, Buffer.from([0x08, 0x80, 0x1e, 0x1d, 0x8f, 0xc2, 0xef, 0x41])); // 3840, then 29.97 as a float
    return Buffer.concat([header, msg(2, mode ? Buffer.concat([video, msg(4, Buffer.from(mode))]) : video)]);
  };
  const profile = (b: Buffer) => profileFromDji(parseDjiMeta(b)!)?.profile ?? null;

  it("reads normal, HLG and D-Log M from an Osmo Pocket 3's own data", () => {
    expect(profile(packet("dvtm_PP-101.proto", []))).toBe("rec709");
    expect(profile(packet("dvtm_PP-101.proto", [8, 9]))).toBe("hlg");
    expect(profile(packet("dvtm_PP-101.proto", [8, 19]))).toBe("dji-dlog-m");
  });

  it("reads the Osmo Pocket 4P's file tag, and claims nothing for a name it does not know", () => {
    const tag = (s: string | null) => profileFromDjiTag(s)?.profile ?? null;
    expect(["D-Log", "D-Log2", "D-Log 2", "D-Log M", "Rec.2100 HLG"].map(tag)).toEqual(["dji-dlog", "dji-dlog2", "dji-dlog2", "dji-dlog-m", "hlg"]);
    expect(["", null, "Rec.709", "D-Log 3"].map(tag)).toEqual([null, null, null, null]);
  });

  it("claims nothing for a mode or a camera it does not know, or data that is not whole", () => {
    expect(profile(packet("dvtm_PP-101.proto", [8, 77]))).toBeNull();
    expect(profile(packet("dvtm_PP-101.proto"))).toBeNull();
    expect(profile(packet("dvtm_AVATA2.proto", [8, 2]))).toBeNull();
    const whole = packet("dvtm_PP-101.proto", [8, 19]);
    for (let n = 0; n < whole.length; n++) {
      const m = parseDjiMeta(whole.subarray(0, n));
      expect(m && profileFromDji(m)).toBeNull();
    }
  });
});

describe("detect and apply on clips", () => {
  let dir: string;
  let footage: string;
  let manifestPath: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-color-"));
    footage = join(dir, "footage");
    await mkdir(footage);
    await writeCube(join(dir, "enc.cube"), buildEncodeLut("sony-slog3-sgamut3cine", { size: 65 }));
    const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd: dir });
    ff(["-f", "lavfi", "-i", `${NATURAL},lut3d=file=enc.cube`, ...ENC, "footage/C0001.MP4"]);
    await writeFile(join(footage, "C0001M01.XML"), SONY_XML);
    await copyFile(join(footage, "C0001.MP4"), join(footage, "mystery_log.mp4"));
    ff(["-f", "lavfi", "-i", NATURAL, ...ENC, "footage/plain.mp4"]);
    // Tag the frames, not the encoder: ffmpeg 9.1 + libx264 drop -color_trc / -color_primaries output options.
    ff(["-f", "lavfi", "-i", `${NATURAL},setparams=color_trc=arib-std-b67:color_primaries=bt2020:colorspace=bt2020nc`, ...ENC, "footage/phone_hlg.mp4"]);
    const scan = await scanFolder(footage, { workDir: join(dir, "work") });
    manifestPath = scan.manifestPath;
  }, 180_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads Sony's sidecar XML", async () => {
    expect(await readSonyMeta(join(footage, "C0001.MP4"))).toEqual({ gamma: "s-log3-cine", primaries: "S-Gamut3.Cine/SGamut3Cine", model: "ILCE-7SM3" });
    expect(await readSonyMeta(join(footage, "plain.mp4"))).toBeNull();
  });

  it("detects each clip's profile, and flags log that the file does not name", async () => {
    const { plan } = await detectColor(manifestPath, { createdAt: "2026-01-01T00:00:00.000Z" });
    expect(plan.look).toBe("none"); // accurate conversion only, unless the user picks a look
    const by = (rel: string) => plan.clips.find((c) => c.relPath === rel)!;
    expect(by("C0001.MP4")).toMatchObject({ profile: "sony-slog3-sgamut3cine", source: "metadata", camera: "ILCE-7SM3", looksLog: true });
    expect(by("phone_hlg.mp4")).toMatchObject({ profile: "hlg", source: "metadata" });
    expect(by("plain.mp4")).toMatchObject({ profile: "rec709", source: "default", looksLog: false });
    expect(by("mystery_log.mp4")).toMatchObject({ profile: null, source: "unknown", looksLog: true });
  });

  it("tells ordinary footage from log by its darkest spot and strongest colour, and by the camera's other clips", async () => {
    // The overall values of a real Osmo Nano clip shot in normal colour; the extremes are chosen within what such clips measured.
    const flat = { lowLuma: 47, highLuma: 181, saturation: 20.6 };
    expect(looksLikeLog({ ...flat, darkest: 19, maxSaturation: 40 })).toBe(false);
    expect(looksLikeLog({ ...flat, darkest: 28, maxSaturation: 69 })).toBe(false);
    expect(looksLikeLog({ ...flat, darkest: 24, maxSaturation: 20 })).toBe(true);
    // The darkest limit is below what every published log curve writes for black, on the 8-bit legal scale.
    for (const p of INPUT_PROFILES.filter((p) => p.support === "formula" && p.curve && !/hlg|pq/.test(p.id))) {
      const c = CURVES[p.curve!];
      const black = c.encode(0);
      expect((c.signal === "cv" ? black * 1023 / 4 : 16 + 219 * black), p.id).toBeGreaterThan(LOG_LOOK_THRESHOLDS.minDarkest);
    }
    expect(cameraLooksLog([true, false, false])).toBe(false);
    expect(cameraLooksLog([true, false])).toBe(false);
    expect(cameraLooksLog([true, true, false])).toBe(true);
  });

  it("takes one flat clip among a camera's ordinary ones as a flat scene", async () => {
    const shoot = join(dir, "shoot");
    await mkdir(shoot);
    const tag = (from: string, to: string) =>
      execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(footage, from), "-c", "copy", "-movflags", "use_metadata_tags", "-metadata", "make=Test", "-metadata", "model=Cam", join(shoot, to)]);
    tag("mystery_log.mp4", "a.mp4");
    tag("plain.mp4", "b.mp4");
    tag("plain.mp4", "c.mp4");
    const scan = await scanFolder(shoot, { workDir: join(dir, "shoot-work") });
    const { plan } = await detectColor(scan.manifestPath);
    expect(plan.clips.map((c) => [c.camera, c.profile, c.looksLog])).toEqual(Array(3).fill(["Test Cam", "rec709", false]));
    expect(plan.clips[0]!.evidence.join()).toContain("flat scene, not log");
  }, 120_000);

  it("takes a Pocket 4P clip's colour mode from its tag, also where an earlier plan could not tell", async () => {
    const shoot = join(dir, "pocket4p");
    await mkdir(shoot);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(footage, "mystery_log.mp4"), "-c", "copy", "-movflags", "use_metadata_tags", "-metadata", "make=DJI", "-metadata", "model=OsmoPocket4P", "-metadata", "com.dji.camera.ColorGammaSxS=D-Log", join(shoot, "a.mp4")]);
    const { manifestPath: mp } = await scanFolder(shoot, { workDir: join(dir, "pocket4p-work") });
    const { plan } = await detectColor(mp);
    expect(plan.clips[0]).toMatchObject({ profile: "dji-dlog", source: "metadata" });
    const old = (evidence: string) => ({ ...plan, clips: [{ ...plan.clips[0]!, profile: null, source: "unknown" as const, evidence: [evidence] }] });
    expect(isBeforeDjiMeta(old("DJI metadata: does not name the colour mode"))).toBe(true); // 0.1.14 and 0.1.15
    expect(isBeforeDjiMeta(old("DJI's own data: does not name the colour mode"))).toBe(false);
    expect(isBeforeDjiMeta(plan)).toBe(false);
  }, 120_000);

  it("keeps rules between runs and applies them", async () => {
    await detectColor(manifestPath, { clipRules: { "mystery_log.mp4": "sony-slog3-sgamut3cine" }, look: "cinematic" });
    const { plan } = await detectColor(manifestPath);
    expect(plan.look).toBe("cinematic");
    expect(plan.clips.find((c) => c.relPath === "mystery_log.mp4")).toMatchObject({ profile: "sony-slog3-sgamut3cine", source: "clip-rule" });
  });

  it("protects linked colour output folders and plans", async () => {
    const file = join(dir, "work", "color.json");
    const original = join(dir, "original.json");
    await detectColor(manifestPath);
    await rename(file, original);
    await symlink(original, file);
    const before = await readFile(original, "utf8");
    try {
      await expect.soft(detectColor(manifestPath, { look: "none" })).rejects.toThrow(/linked/);
      expect.soft(await readFile(original, "utf8") === before).toBe(true);
    } finally {
      await rm(file);
      await rename(original, file);
    }
    const color = join(dir, "work", "color");
    const outside = join(dir, "outside");
    await mkdir(outside);
    await symlink(outside, color);
    try {
      await expect.soft(applyColor(manifestPath, { size: 2 })).rejects.toThrow(/linked/);
      expect(existsSync(join(outside, "luts"))).toBe(false);
    } finally {
      await rm(color);
    }
  });

  it("writes one LUT per profile and renders before|after previews", async () => {
    const r = await applyColor(manifestPath, { preview: true, size: 33 });
    const work = join(dir, "work");
    const slog = r.groups.find((g) => g.profile === "sony-slog3-sgamut3cine")!;
    expect(slog.clips.sort()).toEqual(["C0001.MP4", "mystery_log.mp4"]);
    expect((await readCube(join(work, slog.lut))).size).toBe(33);
    expect(r.groups.map((g) => g.profile).sort()).toEqual(["hlg", "rec709", "sony-slog3-sgamut3cine"]);
    expect(r.previews).toBe(4);
    const plan = await readColorPlan(join(work, "color.json"));
    for (const c of plan.clips) {
      expect(existsSync(join(work, c.preview!))).toBe(true);
      const w = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0", join(work, c.preview!)]).toString().trim();
      expect(Number(w)).toBe(640 * 2);
    }
  });

  it("restores the S-Log3 clip to what was shot", async () => {
    await detectColor(manifestPath, { look: "none" });
    const r = await applyColor(manifestPath, { size: 65 });
    const work = join(dir, "work");
    const lut = r.groups.find((g) => g.profile === "sony-slog3-sgamut3cine")!.lut;
    const original = frame(footage, ["-ss", "1", "-i", "plain.mp4", "-vf", "scale=160:90"]);
    const restored = frame(work, ["-ss", "1", "-i", join(footage, "C0001.MP4"), "-vf", `scale=160:90,format=rgb24,lut3d=file=${lut}`]);
    const flat = frame(footage, ["-ss", "1", "-i", "C0001.MP4", "-vf", "scale=160:90"]);
    expect(meanDiff(original, restored)).toBeLessThan(6);
    expect(meanDiff(original, flat)).toBeGreaterThan(15);
  });

  it("skips profiles that need a manufacturer LUT until one is given", async () => {
    await detectColor(manifestPath, { clipRules: { "mystery_log.mp4": "dji-dlog-m" } });
    const r = await applyColor(manifestPath);
    expect(r.skipped).toEqual([{ clip: "mystery_log.mp4", code: "needs-official-lut", profile: "dji-dlog-m", reason: expect.stringMatching(/manufacturer's LUT/) }]);
    await writeCube(join(dir, "official.cube"), buildLut({ profileId: "rec709", size: 9 }));
    await detectColor(manifestPath, { officialLuts: { "dji-dlog-m": join(dir, "official.cube") } });
    const r2 = await applyColor(manifestPath, { size: 17 });
    expect(r2.skipped).toEqual([]);
    expect(r2.groups.some((g) => g.profile === "dji-dlog-m")).toBe(true);
  });
});
