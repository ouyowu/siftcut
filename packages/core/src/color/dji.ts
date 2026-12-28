import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";

const exec = promisify(execFile);

/**
 * DJI cameras tag every file Rec.709, D-Log M too; the colour mode is only in their "djmd" data track: protobuf messages,
 * whose first packet describes the recording. Field 1.1.1 names the layout, 2.4.1 is the colour mode.
 */
export interface DjiMeta {
  proto: string;
  /** The colour mode's number; 0 when its message is there but empty (protobuf leaves zeros out); null without one. */
  mode: number | null;
}

/** Layouts whose field 2.4.1 is known to be the colour mode. In others the number means something else (Neo 2, Avata 2). */
const KNOWN = new Set(["dvtm_PP-101.proto" /* Osmo Pocket 3 */, "dvtm_ow001.proto" /* Osmo Nano */, "dvtm_oq101.proto" /* Osmo 360 */, "dvtm_ac206.proto" /* Osmo Action 6 */]);
const MODES: Record<number, { profile: string; name: string }> = {
  0: { profile: "rec709", name: "normal" },
  9: { profile: "hlg", name: "HLG" },
  19: { profile: "dji-dlog-m", name: "D-Log M" },
};

export function profileFromDji(m: DjiMeta): { profile: string; evidence: string } | null {
  const mode = KNOWN.has(m.proto) && m.mode !== null ? MODES[m.mode] : undefined;
  return mode ? { profile: mode.profile, evidence: `${DJI_EVIDENCE}: colour mode ${mode.name}` } : null;
}
/** Changed whenever more cameras can be told, so plans that could not tell a clip are detected again. */
export const DJI_EVIDENCE = "DJI's own data";

/** The Osmo Pocket 4P names its colour mode in a file tag instead (`com.dji.camera.ColorGammaSxS`); null when it is not one of these. */
export function profileFromDjiTag(gamma: string | null): { profile: string; evidence: string } | null {
  const name = (gamma ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const profile = name === "dlog" ? "dji-dlog" : name === "dlog2" ? "dji-dlog2" : name === "dlogm" ? "dji-dlog-m" : name.endsWith("hlg") ? "hlg" : null;
  return profile && { profile, evidence: `${DJI_EVIDENCE}: colour mode ${gamma}` };
}

/** The bytes of a protobuf message's first field `no` of wire type `wire` (0: a number, 2: bytes); null without one. */
function field(b: Buffer, no: number, wire: 0 | 2): Buffer | number | null {
  let i = 0;
  const varint = () => {
    let v = 0;
    for (let mul = 1; ; mul *= 128) {
      const c = b[i++];
      if (c === undefined) throw new Error("cut short");
      v += (c & 127) * mul;
      if (c < 128) return v;
    }
  };
  while (i < b.length) {
    const key = varint();
    const type = key % 8;
    let value: Buffer | number | null = null;
    if (type === 0) value = varint();
    else if (type === 1) i += 8;
    else if (type === 5) i += 4;
    else if (type === 2) {
      const n = varint();
      if (i + n > b.length) throw new Error("cut short");
      value = b.subarray(i, i + n);
      i += n;
    } else throw new Error(`wire type ${type}`);
    if (Math.floor(key / 8) === no && type === wire) return value;
  }
  return null;
}

export function parseDjiMeta(packet: Buffer): DjiMeta | null {
  const at = (path: number[], wire: 0 | 2) => path.reduce<Buffer | number | null>((b, no, i) => (Buffer.isBuffer(b) ? field(b, no, i === path.length - 1 ? wire : 2) : null), packet);
  try {
    const proto = at([1, 1, 1], 2);
    if (!Buffer.isBuffer(proto)) return null;
    const mode = Buffer.isBuffer(at([2, 4], 2)) ? ((at([2, 4, 1], 0) as number | null) ?? 0) : null;
    return { proto: proto.toString("utf8"), mode };
  } catch {
    return null;
  }
}

/** What a DJI file's own data track says; null without that track. */
export async function readDjiMeta(file: string, tools: Pick<ToolPaths, "ffmpeg" | "ffprobe">): Promise<DjiMeta | null> {
  const r = await run(tools.ffprobe, ["-v", "error", "-show_entries", "stream=index,codec_tag_string", "-of", "json", file]);
  const track = (JSON.parse(r.stdout) as { streams?: { index: number; codec_tag_string?: string }[] }).streams?.find((s) => s.codec_tag_string === "djmd");
  if (!track) return null;
  const { stdout } = await exec(tools.ffmpeg, ["-v", "error", "-i", file, "-map", `0:${track.index}`, "-c", "copy", "-frames:d", "1", "-f", "data", "-"], { encoding: "buffer", maxBuffer: 16 * 1024 * 1024 });
  return parseDjiMeta(stdout);
}
