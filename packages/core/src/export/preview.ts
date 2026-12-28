import { rejectLinkedOutput } from "../paths.ts";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { buildLut, getProfile, readCube, writeCube, type Balance, type ColorClip, type ColorPlan } from "../color/index.ts";
import { noopProgress, type ProgressHandler } from "../events.ts";
import { framesToSeconds, toNumber, toString } from "../time/rational.ts";
import { hardwareDecode, type ToolPaths } from "../tools.ts";
import { MOTION_SCALE, PUNCH_SCALE } from "../plan/schema.ts";
import { mapLimit, run } from "../util/exec.ts";
import { END_FADE_SEC, samplesAt, zoomKeys, type Piece, type Timeline, type TimelineMusic } from "./timeline.ts";
import { secondsToFrames } from "../time/rational.ts";

const LONG_SIDE = 1280;
const AUDIO_RATE = 48000;
/** 16-bit stereo PCM. */
const BYTES_PER_SAMPLE = 4;

/**
 * A slow push in or pull out over `frames` frames, as a perspective map of a centred rectangle shrinking (or growing)
 * by MOTION_SCALE: sub-pixel and cubic, so it does not step the way zoompan does on whole pixels.
 */
function zoom(motion: "in" | "out", frames: bigint): string {
  const [a, b] = motion === "in" ? MOTION_SCALE : [MOTION_SCALE[1], MOTION_SCALE[0]];
  return scaled(`(${a}+${(b - a).toFixed(4)}*in/${Math.max(1, Number(frames) - 1)})`);
}

/** Scale keyframes [frame, scale], straight lines between them; the first and last hold before and after. */
function keyed(keys: readonly [bigint, number][]): string {
  let z = String(keys.at(-1)![1]);
  for (let i = keys.length - 1; i > 0; i--) {
    const [[f0, v0], [f1, v1]] = [keys[i - 1]!, keys[i]!];
    z = `if(lt(in,${f1}),${v0}+${(v1 - v0).toFixed(4)}*(in-${f0})/${f1 - f0},${z})`;
  }
  return scaled(`(if(lt(in,${keys[0]![0]}),${keys[0]![1]},${z}))`);
}

/** The frame enlarged around its middle by the expression `z`. */
function scaled(z: string): string {
  const [l, r, top, bottom] = [`W/2-W/2/${z}`, `W/2+W/2/${z}`, `H/2-H/2/${z}`, `H/2+H/2/${z}`];
  return `perspective=x0='${l}':y0='${top}':x1='${r}':y1='${top}':x2='${l}':y2='${bottom}':x3='${r}':y3='${bottom}':interpolation=cubic:eval=frame`;
}

/** A song's level going from one of `levels` to the next (TimelineMusic), as ffmpeg's volume filter. */
function rising(levels: NonNullable<TimelineMusic["levels"]>, seconds: (frames: bigint) => number): string {
  const steps = levels.slice(1).flatMap((b, i) => {
    const a = levels[i]!;
    const [from, length] = [seconds(a.at), seconds(b.at - a.at)];
    return a.db === b.db ? [] : [`${(b.db - a.db).toFixed(3)}*clip((t-${from.toFixed(6)})/${length.toFixed(6)},0,1)`];
  });
  return `volume=eval=frame:volume='pow(10,(${[levels[0]!.db.toFixed(3), ...steps].join("+")})/20)'`;
}

export interface PreviewWarning {
  code: "no_lut";
  message: string;
}

export interface RenderPreviewOptions {
  out: string;
  /** Prefix for this render’s own scratch folder. */
  tmpDir: string;
  tools: Pick<ToolPaths, "ffmpeg">;
  color: ColorPlan;
  /** Paths in the colour plan are relative to this. */
  workDir: string;
  /** Each shot's balance (`siftcut color balance`), baked into its LUT. */
  balance?: Balance | null;
  onProgress?: ProgressHandler;
}

/**
 * Writes the LUT a clip needs (conversion only, look "none", plus its balance if there is one) and returns its file
 * name; null when it needs none. `size` (default 33) is for LUTs shared by clips: one per balanced clip at 65 would be ~8 MB each.
 */
export function lutWriter(o: Pick<RenderPreviewOptions, "color" | "tmpDir" | "workDir" | "balance"> & { size?: number }, warnings: PreviewWarning[]) {
  const written = new Map<string, Promise<string | null>>();
  const unknownLog = new Map<string, { warning: PreviewWarning; clips: string[] }>();
  /** One warning per camera for clips that look like log in no known format (171 of 199 on one shoot). */
  const looksLog = (c: ColorClip) => {
    const camera = c.camera ?? "";
    let entry = unknownLog.get(camera);
    if (!entry) {
      entry = { warning: { code: "no_lut", message: "" }, clips: [] };
      unknownLog.set(camera, entry);
      warnings.push(entry.warning);
    }
    if (entry.clips.includes(c.relPath)) return null;
    entry.clips.push(c.relPath);
    entry.warning.message = unknownLogMessage(c.camera, entry.clips);
    return null;
  };
  return (clipId: string): Promise<string | null> => {
    const gains = o.balance?.clips.find((x) => x.clipId === clipId)?.gains;
    const look = o.color.look ?? "none";
    const c = o.color.clips.find((x) => x.clipId === clipId) ?? ((gains || look !== "none") ? ({ clipId, profile: "rec709", range: "legal" } as ColorClip) : undefined);
    if (!c) return Promise.resolve(null);
    if (!c.profile) return Promise.resolve(c.looksLog ? looksLog(c) : null);
    const base = gains ? `${clipId.replace(/[^\w.-]/g, "_")}_balanced` : `${c.profile}_${c.range}`;
    const key = look === "none" ? base : `${base}_${look}`;
    if (!written.has(key)) written.set(key, write(c, key, gains));
    return written.get(key)!;
  };
  async function write(c: ColorClip, key: string, balance?: readonly [number, number, number]): Promise<string | null> {
    const look = o.color.look ?? "none";
    const warn = (why: string) => {
      warnings.push({ code: "no_lut", message: `${c.relPath}${why} The preview shows such clips as recorded.` });
      return null;
    };
    const profile = getProfile(c.profile!);
    if (profile.support === "none" && !balance && look === "none") return null;
    const path = o.color.officialLuts[profile.id];
    if (profile.support === "official-lut" && !path) return warn(` needs the manufacturer's LUT for ${profile.name.en}: \`siftcut color detect <folder> --official-lut "${profile.id}=<the .cube file>"\`.`);
    const officialLut = path && profile.support === "official-lut" ? await readCube(isAbsolute(path) ? path : resolve(o.workDir, path)) : undefined;
    const name = `${key}.cube`;
    rejectLinkedOutput(join(o.tmpDir, name));
    await writeCube(join(o.tmpDir, name), buildLut({ profileId: profile.id, lookId: look, range: c.range, size: balance ? 33 : (o.size ?? 33), officialLut, balance }));
    return name;
  }
}

/**
 * The file does not name its log format (of DJI's cameras, only some layouts of their metadata are known), so SiftCut does not guess:
 * it names the clips and the command that tells it.
 */
export function unknownLogMessage(camera: string | null, clips: readonly string[]): string {
  const which = clips.length === 1 ? `${clips[0]} looks` : `${clips.length} clips (${clips[0]}, …) look`;
  const from = camera ? ` from ${camera}` : "";
  const rule = camera ? `--camera "${camera}=<profile>"` : `--clip "<file>=<profile>"`;
  const dji = /^DJI/i.test(camera ?? "")
    ? ` If it is DJI's D-Log M (no published formula), add --official-lut "dji-dlog-m=<DJI's D-Log M to Rec.709 .cube>" with ${rule.replace("<profile>", "dji-dlog-m")}.`
    : "";
  return `${which} like log${from}, but the files do not say which format, so no LUT is applied. Tell SiftCut with \`siftcut color detect <folder> ${rule}\` (\`siftcut color profiles\` lists them).${dji} The preview shows such clips as recorded.`;
}

/**
 * A low-bitrate MP4 of the timeline, only for watching. Every piece is cut to its exact number of frames and audio
 * samples; the audio is joined uncompressed and encoded once, because encoding pieces adds gaps where they join.
 */
export async function renderPreview(t: Timeline, o: RenderPreviewOptions): Promise<{ warnings: PreviewWarning[] }> {
  const emit = o.onProgress ?? noopProgress;
  const warnings: PreviewWarning[] = [];
  const scale = Math.min(1, LONG_SIDE / Math.max(t.width, t.height));
  const even = (x: number) => Math.max(2, Math.round((x * scale) / 2) * 2);
  const [width, height] = [even(t.width), even(t.height)];
  o = { ...o, tmpDir: await mkdtemp(`${o.tmpDir}-`) };
  const lutFor = lutWriter(o, warnings);
  const name = (i: number, ext: string) => `${String(i).padStart(5, "0")}.${ext}`;

  try {
    emit({ type: "stage", stage: "preview", message: `${t.pieces.length} pieces` });
    let done = 0;
    // Pieces next to a dissolve are rendered with half of it beyond their cut, so the overlap keeps every cut in place.
    // Their sound is trimmed back to the piece itself when it is joined, so it stays in step.
    const dissolveIn = (p: Piece | undefined) => (p ? p.dissolveIn : 0n);
    const extended = (p: Piece, i: number): Piece => {
      const head = dissolveIn(p) / 2n;
      const tail = dissolveIn(t.pieces[i + 1]) / 2n;
      if (!head && !tail) return p;
      const before = secondsToFrames(framesToSeconds(head, t.fps), p.media.fps);
      return { ...p, sourceFrame: p.sourceFrame - before, offset: p.offset - head, duration: p.duration + head + tail, ...(p.zooms && { zooms: p.zooms.map((z) => ({ ...z, at: z.at + head, end: z.end + head })) }) };
    };
    await mapLimit(t.pieces, 2, async (p, i) => {
      await renderPiece(t, extended(p, i), { width, height, lut: await lutFor(p.media.clipId), video: name(i, "mov"), audio: name(i, "pcm") }, o);
      emit({ type: "progress", stage: "preview", done: ++done, total: t.pieces.length, item: p.media.clipId });
    });
    // B-roll: rendered the same way, then laid over the joined picture at its place.
    const overlays = t.overlays ?? [];
    await mapLimit(overlays, 2, async (v, i) => {
      await renderPiece(t, v, { width, height, lut: await lutFor(v.media.clipId), video: `b${name(i, "mov")}`, audio: `b${name(i, "pcm")}` }, o);
    });

    // Runs of pieces between dissolves are joined as they are; the runs then overlap by each dissolve (xfade).
    const runs: number[][] = [];
    t.pieces.forEach((p, i) => (i === 0 || dissolveIn(p) ? runs.push([i]) : runs.at(-1)!.push(i)));
    for (const [k, run] of runs.entries()) await writeFile(join(o.tmpDir, `list${k}.txt`), run.map((i) => `file '${name(i, "mov")}'\n`).join(""));
    const seconds = (frames: bigint) => toNumber(framesToSeconds(frames, t.fps));
    if (runs.length > 1) for (const k of runs.keys()) await run(o.tools.ffmpeg, ["-nostdin", "-v", "error", "-y", "-f", "concat", "-i", `list${k}.txt`, "-c", "copy", `run${k}.mov`], { cwd: o.tmpDir });
    // Pieces with a LUT are tagged bt709, the others not; where the tags change inside a joined run, ffmpeg 9 rebuilds
    // the filter graph, and xfade, its first input already read, then ends the picture early without an error.
    // `-reinit_filter 0` keeps the graph (HANG.md, Chiang Mai trail shops, 2026-12-08).
    const keep = ["-reinit_filter", "0"];
    const pictures = runs.length > 1 ? runs.flatMap((_, k) => [...keep, "-i", `run${k}.mov`]) : [...keep, "-f", "concat", "-i", "list0.txt"];
    let joined = "0:v:0";
    const fades: string[] = [];
    let length = 0;
    runs.forEach((r, k) => {
      const own = r.reduce((s, i) => s + seconds(extended(t.pieces[i]!, i).duration), 0);
      if (k === 0) return void (length = own);
      const d = seconds(dissolveIn(t.pieces[r[0]!]));
      fades.push(`[${joined}][${k}:v:0]xfade=transition=fade:duration=${d.toFixed(6)}:offset=${(length - d).toFixed(6)}[x${k}]`);
      joined = `x${k}`;
      length += own - d;
    });
    for (const [i, p] of t.pieces.entries()) {
      const pcm = await readFile(join(o.tmpDir, name(i, "pcm")));
      const at = (frames: bigint) => Number(samplesAt(frames, t.fps, AUDIO_RATE)) * BYTES_PER_SAMPLE;
      const skip = at(p.offset) - at(extended(p, i).offset);
      await appendFile(join(o.tmpDir, "audio.pcm"), pcm.subarray(skip, skip + at(p.offset + p.duration) - at(p.offset)));
    }
    // A montage plays its songs at their places: each trimmed to its part, faded in over a moment where it does not
    // begin at its start or follows another, faded out at its end (over the last second for the last song), delayed
    // to its place, then mixed without changing their levels and padded to the cut's length.
    const titles = t.titles ?? [];
    const pictureInputs = (runs.length > 1 ? runs.length : 1) + overlays.length + titles.length;
    const songs = t.music ?? [];
    // The clips' own sound plays too unless none has any (a montage): a talking cut with a song under its teaser.
    const effects = t.sounds ?? [];
    const mix = songs.length + effects.length > 0;
    const own = !mix || t.pieces.some((p) => p.media.audioChannels > 0);
    const pcm = ["-f", "s16le", "-ar", String(AUDIO_RATE), "-ac", "2", "-i", "audio.pcm"];
    const sound = [...songs.flatMap((m) => ["-ss", seconds(m.start).toFixed(6), "-t", seconds(m.duration).toFixed(6), "-i", m.path]), ...effects.flatMap((s) => ["-i", s.path]), ...(own ? pcm : [])];
    const graph = [...fades];
    const overlayInputs = overlays.flatMap((_, i) => ["-i", `b${name(i, "mov")}`]);
    overlays.forEach((v, i) => {
      const at = seconds(v.offset).toFixed(6);
      graph.push(`[${pictureInputs - titles.length - overlays.length + i}:v:0]setpts=PTS-STARTPTS+${at}/TB[b${i}]`, `[${joined}][b${i}]overlay=eof_action=pass[o${i}]`);
      joined = `o${i}`;
    });
    // Rendered titles over everything, their alpha kept, from their place for as long as the timeline gives them.
    const titleInputs = titles.flatMap((v) => ["-i", v.media.path]);
    titles.forEach((v, i) => {
      const fit = `scale=${width}:${height}:force_original_aspect_ratio=decrease,format=yuva420p`;
      graph.push(`[${pictureInputs - titles.length + i}:v:0]trim=duration=${seconds(v.duration).toFixed(6)},${fit},setpts=PTS-STARTPTS+${seconds(v.offset).toFixed(6)}/TB[t${i}]`, `[${joined}][t${i}]overlay=(W-w)/2:(H-h)/2:eof_action=pass[u${i}]`);
      joined = `u${i}`;
    });
    const filtered = fades.length > 0 || overlays.length > 0 || titles.length > 0;
    if (mix) {
      // The next piece carrying on in the same song (the teaser's, going on under the talk): no fades there, as in the
      // timeline; 10 ms against a click. They made a dip of 0.3 s on either side (REPORT-EP2-PEAK).
      const goesOn = (a?: (typeof songs)[number], b?: (typeof songs)[number]) => {
        if (!a || !b || a.path !== b.path || a.at + a.duration !== b.at) return false;
        const off = a.start + a.duration - b.start;
        return off >= -1n && off <= 1n;
      };
      songs.forEach((m, k) => {
        const d = seconds(m.duration);
        const last = k === songs.length - 1;
        const fade = m.fadeOut ? seconds(m.fadeOut) : last ? Math.min(1, d / 2) : goesOn(m, songs[k + 1]) ? 0.01 : Math.min(0.3, d / 4);
        const fadeIn = m.fadeIn ? seconds(m.fadeIn) : goesOn(songs[k - 1], m) ? 0.01 : k > 0 || m.start > 0n ? 0.3 : 0;
        const delay = Math.round(seconds(m.at) * 1000);
        graph.push(
          `[${pictureInputs + k}:a:0]aresample=${AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end=${d.toFixed(6)}${m.levels ? `,${rising(m.levels, seconds)}` : m.gainDb ? `,volume=${m.gainDb}dB` : ""}` +
            `${fadeIn ? `,afade=t=in:d=${fadeIn.toFixed(6)}` : ""},afade=t=out:st=${Math.max(0, d - fade).toFixed(6)}:d=${fade.toFixed(6)},adelay=${delay}|${delay}[s${k}]`,
        );
      });
      effects.forEach((s, k) => {
        const delay = Math.round(seconds(s.at) * 1000);
        graph.push(`[${pictureInputs + songs.length + k}:a:0]aresample=${AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${s.gainDb}dB,adelay=${delay}|${delay}[e${k}]`);
      });
      const mixed = [...songs.map((_, k) => `[s${k}]`), ...effects.map((_, k) => `[e${k}]`), ...(own ? [`[${pictureInputs + songs.length + effects.length}:a:0]`] : [])];
      // apad ends by itself at the cut's length: a bare apad after amix sometimes never stopped on ffmpeg 9.1, atrim
      // notwithstanding (HANG.md).
      graph.push(`${mixed.join("")}amix=inputs=${mixed.length}:normalize=0:duration=longest,apad=whole_dur=${seconds(t.duration).toFixed(6)},atrim=end=${seconds(t.duration).toFixed(6)}[sound]`);
    }
    // The cut ends on a fade to black, picture and sound, over its last second.
    const end = seconds(t.duration);
    const out = Math.min(END_FADE_SEC, end / 4);
    graph.push(
      `[${filtered ? joined : "0:v:0"}]fade=t=out:st=${(end - out).toFixed(6)}:d=${out.toFixed(6)}[vend]`,
      `[${mix ? "sound" : `${pictureInputs}:a:0`}]afade=t=out:st=${(end - out).toFixed(6)}:d=${out.toFixed(6)}[aend]`,
    );
    await run(
      o.tools.ffmpeg,
      [
        "-nostdin", "-v", "error", "-y",
        ...pictures,
        ...overlayInputs,
        ...titleInputs,
        ...sound,
        "-filter_complex", graph.join(";"),
        "-map", "[vend]",
        "-map", "[aend]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
        "-c:a", "aac", "-b:a", "128k",
        "-metadata", "title=SiftCut preview (low quality, not for delivery)", "-movflags", "+faststart",
        resolve(o.out),
      ],
      { cwd: o.tmpDir },
    );
  } finally {
    await rm(o.tmpDir, { recursive: true, force: true });
  }
  return { warnings };
}

async function renderPiece(
  t: Timeline,
  p: Piece,
  out: { width: number; height: number; lut: string | null; video: string; audio: string },
  o: RenderPreviewOptions,
): Promise<void> {
  const { media: m } = p;
  // Seek half a frame early so rounding never skips the first frame; the audio then starts that much later.
  const start = toNumber(framesToSeconds(p.sourceFrame, m.fps));
  const early = Math.min(start, 0.5 / toNumber(m.fps));
  const samples = samplesAt(p.offset + p.duration, t.fps, AUDIO_RATE) - samplesAt(p.offset, t.fps, AUDIO_RATE);
  const fade = samplesAt(p.fade, t.fps, AUDIO_RATE);
  const { width: w, height: h } = out;
  const video = [
    "setpts=PTS-STARTPTS",
    `fps=${toString(t.fps)}`,
    "tpad=stop=-1:stop_mode=clone", // in case the file ends a frame early
    // End the stream here too, not only through -frames:v: with a second output (the audio) ffmpeg 6 keeps pulling the
    // endless padded video and never exits; newer versions stop on their own.
    `trim=end_frame=${p.duration}`,
    ...(p.fill
      ? [`scale=${w}:${h}:force_original_aspect_ratio=increase:out_range=tv`, `crop=${w}:${h}:min(max(iw*${p.frameX.toFixed(4)}-ow/2\\,0)\\,iw-ow):(ih-oh)/2`]
      : p.blur
        ? // The whole frame over an enlarged, blurred copy of itself (the background), as phone apps do.
          [`scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv,split[fg][bg];[bg]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2[blurred];[blurred][fg]overlay=(W-w)/2:(H-h)/2`]
        : [`scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv`, `pad=${w}:${h}:-1:-1`]),
    "setsar=1",
    ...(p.motion ? [zoom(p.motion, p.duration)] : p.zooms ? [keyed(zoomKeys(p))] : []),
    ...(p.punchIn ? [`scale=iw*${PUNCH_SCALE}:ih*${PUNCH_SCALE}`, `crop=${w}:${h}`] : []),
    // Passed by bare file name with cwd = its directory, so the path never needs filtergraph escaping.
    ...(out.lut ? [`lut3d=file=${out.lut}`, "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709"] : []),
    "format=yuv420p",
  ];
  const toSize = [`aresample=${AUDIO_RATE}`, "aformat=sample_fmts=s16:channel_layouts=stereo", "apad", `atrim=end_sample=${samples}`];
  const audio = m.audioChannels
    ? [`[0:a:0]atrim=start=${early.toFixed(6)}`, "asetpts=PTS-STARTPTS", ...(m.gainDb ? [`volume=${m.gainDb}dB`] : []), ...toSize, `afade=t=in:ns=${fade}`, `afade=t=out:ss=${samples - fade}:ns=${fade}`]
    : [`anullsrc=r=${AUDIO_RATE}:cl=stereo`, ...toSize];
  await run(
    o.tools.ffmpeg,
    [
      "-nostdin", "-v", "error", "-y", ...(await hardwareDecode(o.tools)), "-ss", (start - early).toFixed(6), "-i", m.path,
      "-filter_complex", `[0:v:0]${video.join(",")}[v];${audio.join(",")}[a]`,
      // No B-frames and an exact time base, so the pieces join on whole frames.
      "-map", "[v]", "-frames:v", String(p.duration), "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-bf", "0",
      "-video_track_timescale", String(t.fps.num), out.video,
      "-map", "[a]", "-f", "s16le", "-c:a", "pcm_s16le", out.audio,
    ],
    { cwd: o.tmpDir },
  );
}
