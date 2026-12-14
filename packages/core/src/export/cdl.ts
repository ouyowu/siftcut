import { basename } from "node:path";
import type { Balance } from "../color/balance.ts";
import { framesToSeconds, secondsToFrames } from "../time/rational.ts";
import { formatTimecode, type Timeline } from "./timeline.ts";

/**
 * `siftcut color balance` as ASC CDL, for editors who grade themselves instead of using SiftCut's per-shot LUTs. The
 * balance is a gain in linear light applied after the clip's conversion to Rec.709 (2.4 gamma), which on the display
 * values is a slope of gain^(1/2.4): exactly a CDL with that slope, no offset, power 1 and saturation 1. In the editor
 * it belongs on a node after the conversion (log or HDR to Rec.709) and before any look.
 *
 * - `color-balance.ccc`: an ASC ColorCorrectionCollection, one ColorCorrection per clip, its id the clip's file name
 *   (OpenColorIO, Baselight, Nuke and most grading tools read it).
 * - `color-balance.edl`: the cut as a CMX 3600 EDL with `*ASC_SOP` / `*ASC_SAT` per event, the form DaVinci Resolve
 *   imports onto a timeline's clips and that OpenTimelineIO's cmx_3600 adapter reads. Record timecode starts at
 *   00:00:00:00, like the FCPXML timeline; every event is a cut (a dissolve's grade is the clips' own).
 *
 * Clips without a measurable change (all gains 1) are left out of both. Null when no clip of the cut has one.
 */
export function balanceCdl(t: Timeline, balance: Balance): { ccc: string; edl: string } | null {
  const slope = new Map(balance.clips.filter((c) => c.gains.some((g) => Math.abs(g - 1) > 0.0005)).map((c) => [c.clipId, c.gains.map((g) => g ** (1 / 2.4)) as [number, number, number]]));
  const pieces = t.pieces.filter((p) => slope.has(p.media.clipId));
  if (!pieces.length) return null;
  const n = (x: number) => x.toFixed(6);
  const sop = (s: number[]) => `(${s.map(n).join(" ")})(${n(0)} ${n(0)} ${n(0)})(${n(1)} ${n(1)} ${n(1)})`;
  const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const seen = new Set<string>();
  const corrections = pieces.flatMap((p) => {
    if (seen.has(p.media.clipId)) return [];
    seen.add(p.media.clipId);
    const s = slope.get(p.media.clipId)!;
    const why = balance.clips.find((c) => c.clipId === p.media.clipId)!.why;
    return [
      `  <ColorCorrection id="${xml(basename(p.media.path))}">`,
      `    <Description>${xml(`SiftCut colour balance: ${why}`)}</Description>`,
      `    <SOPNode>`,
      `      <Slope>${s.map(n).join(" ")}</Slope>`,
      `      <Offset>${n(0)} ${n(0)} ${n(0)}</Offset>`,
      `      <Power>${n(1)} ${n(1)} ${n(1)}</Power>`,
      `    </SOPNode>`,
      `    <SATNode>`,
      `      <Saturation>${n(1)}</Saturation>`,
      `    </SATNode>`,
      `  </ColorCorrection>`,
    ];
  });
  const ccc = [`<?xml version="1.0" encoding="UTF-8"?>`, `<ColorCorrectionCollection xmlns="urn:ASC:CDL:v1.01">`, ...corrections, `</ColorCorrectionCollection>`, ""].join("\n");

  const events = pieces.map((p, i) => {
    const m = p.media;
    // Source frames in the file's own rate; the piece's length converted from timeline frames.
    const srcFrames = secondsToFrames(framesToSeconds(p.duration, t.fps), m.fps);
    const srcIn = m.startFrame + p.sourceFrame;
    const tc = (f: bigint) => formatTimecode(f, m.fps, m.dropFrame);
    const rec = (f: bigint) => formatTimecode(f, t.fps, false);
    return [
      `${String(i + 1).padStart(3, "0")}  AX       V     C        ${tc(srcIn)} ${tc(srcIn + srcFrames)} ${rec(p.offset)} ${rec(p.offset + p.duration)}`,
      `* FROM CLIP NAME: ${basename(m.path)}`,
      `*ASC_SOP ${sop(slope.get(m.clipId)!)}`,
      `*ASC_SAT ${n(1)}`,
      "",
    ].join("\n");
  });
  const edl = [`TITLE: ${t.name} colour balance`, `FCM: NON-DROP FRAME`, "", ...events].join("\n");
  return { ccc, edl };
}
