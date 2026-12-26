import { basename, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { add, frameDuration, framesToSeconds, fromSecondsFloat, secondsToFrames, toFcpxmlTime, toNumber, type Rational } from "../time/rational.ts";
import { END_FADE_SEC, levelAt, sameRate, sourceStart, zoomKeys, type ExportMedia, type Piece, type Timeline, type TimelineCaption, type TimelineMusic } from "./timeline.ts";
import { MOTION_SCALE, PUNCH_SCALE } from "../plan/schema.ts";

/**
 * FCPXML 1.10, or 1.11 with HDR clips (`versionFor`), for DaVinci Resolve 18+ and Final Cut Pro. The DTD fixes the order of child elements; check
 * changes with scripts/reference/check_exports.py, because Final Cut Pro refuses a file that breaks it.
 */

const COLOR_SPACES: Record<ExportMedia["color"], string> = {
  rec709: "1-1-1 (Rec. 709)",
  hlg: "9-18-9 (Rec. 2020 HLG)",
  pq: "9-16-9 (Rec. 2020 PQ)",
};

/**
 * 1.10 cannot say how a clip's colour is conformed, and Final Cut then converts nothing: HLG clips in the Rec. 709
 * timeline are blown out. From 1.11 on, a file that says nothing gets its automatic conversion (imported both ways into 13.0.1).
 */
const versionFor = (media: Iterable<ExportMedia>) => ([...media].some((m) => m.color !== "rec709") ? "1.11" : "1.10");

/** The only values the DTD allows for conform-rate/srcFrameRate. */
const SOURCE_RATES = ["23.98", "24", "25", "29.97", "30", "47.95", "48", "50", "59.94", "60"];

type Attributes = Record<string, string | number | null>;

export const escape = (s: string) =>
  s
    // Control characters are not allowed in XML; line breaks in attributes would be read as spaces anyway.
    .replace(/[\u0000-\u001f\u007f\ufffe\uffff\ud800-\udfff]+/gu, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function element(name: string, attributes: Attributes, children: string[] = []): string {
  const attrs = Object.entries(attributes)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => ` ${k}="${escape(String(v))}"`)
    .join("");
  if (!children.length) return `<${name}${attrs}/>`;
  return `<${name}${attrs}>\n${children.map((c) => c.replace(/^/gm, "  ")).join("\n")}\n</${name}>`;
}

export function toFcpxml(t: Timeline): string {
  const time = (frames: bigint, fps: Rational) => toFcpxmlTime(framesToSeconds(frames, fps));
  const resources: string[] = [];
  const formats = new Map<string, string>();
  const formatId = (fps: Rational, width: number, height: number, color: ExportMedia["color"]) => {
    const attributes = { frameDuration: toFcpxmlTime(frameDuration(fps)), width, height, colorSpace: COLOR_SPACES[color] };
    const key = JSON.stringify(attributes);
    if (!formats.has(key)) {
      formats.set(key, `r${resources.length + 1}`);
      resources.push(element("format", { id: formats.get(key)!, ...attributes }));
    }
    return formats.get(key)!;
  };
  const sequenceFormat = formatId(t.fps, t.width, t.height, "rec709");

  const assets = new Map<ExportMedia, { id: string; format: string }>();
  const assetOf = (m: ExportMedia) => {
    const known = assets.get(m);
    if (known) return known;
    const format = formatId(m.fps, m.width, m.height, m.color);
    const asset = { id: `r${resources.length + 1}`, format };
    assets.set(m, asset);
    resources.push(
      element(
        "asset",
        {
          id: asset.id,
          name: basename(m.path, extname(m.path)),
          start: time(m.startFrame, m.fps),
          duration: time(m.frames, m.fps),
          hasVideo: 1,
          format,
          videoSources: 1,
          hasAudio: m.audioChannels ? 1 : null,
          audioSources: m.audioChannels ? 1 : null,
          audioChannels: m.audioChannels || null,
          audioRate: m.audioChannels ? m.audioRate : null,
        },
        [element("media-rep", { kind: "original-media", src: pathToFileURL(m.path).href })],
      ),
    );
    return asset;
  };

  // A montage's songs: audio-only assets, each connected (lane -1) below the shot playing when it starts, as Final Cut
  // Pro stores music under a storyline.
  const songAssets = new Map<string, string>();
  const hostOf = (at: bigint) => t.pieces.find((p) => p.offset <= at && at < p.offset + p.duration) ?? t.pieces[0]!;
  const songs = (t.music ?? []).map((m) => {
    if (!songAssets.has(m.path)) {
      songAssets.set(m.path, `r${resources.length + 1}`);
      resources.push(
        element(
          "asset",
          { id: songAssets.get(m.path)!, name: basename(m.path, extname(m.path)), start: "0s", duration: time(m.available, t.fps), hasAudio: 1, audioSources: 1, audioChannels: m.channels, audioRate: m.sampleRate },
          [element("media-rep", { kind: "original-media", src: pathToFileURL(m.path).href })],
        ),
      );
    }
    return { id: songAssets.get(m.path)!, m, host: hostOf(m.at) };
  });
  // Short sounds with the captions, a lane below the songs.
  const sounds = (t.sounds ?? []).map((s) => {
    if (!songAssets.has(s.path)) {
      songAssets.set(s.path, `r${resources.length + 1}`);
      resources.push(
        element(
          "asset",
          { id: songAssets.get(s.path)!, name: basename(s.path, extname(s.path)), start: "0s", duration: time(s.duration, t.fps), hasAudio: 1, audioSources: 1, audioChannels: s.channels, audioRate: s.sampleRate },
          [element("media-rep", { kind: "original-media", src: pathToFileURL(s.path).href })],
        ),
      );
    }
    return { id: songAssets.get(s.path)!, s, host: hostOf(s.at) };
  });
  const captions = (t.captions ?? []).map((c, i) => ({ c, i, host: hostOf(c.at) }));
  let titleRef: string | null = null;
  const basicTitle = () => {
    if (!titleRef) {
      titleRef = `r${resources.length + 1}`;
      resources.push(element("effect", { id: titleRef, name: "Basic Title", uid: ".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti" }));
    }
    return titleRef;
  };

  const within = (p: Piece) => (v: Piece) => v.offset >= p.offset && v.offset < p.offset + p.duration;
  /**
   * Where a piece starts in its file. Final Cut Pro rounds it to the timeline's frames but leaves what is connected to
   * the piece where it was: under a 60 fps clip in a 25 fps cut a song began 1/300 s late and the sequence ended off
   * its frames (Final Cut Pro 13.0.1, 2026-12-17). So a piece with something connected starts on such a frame already.
   */
  const startOf = (p: Piece): Rational => {
    const start = sourceStart(p);
    if (![...songs, ...sounds, ...captions].some((x) => x.host === p) && ![...(t.overlays ?? []), ...(t.titles ?? [])].some(within(p))) return start;
    return framesToSeconds(secondsToFrames(start, t.fps), t.fps);
  };

  const clip = (p: Piece, lane?: number, host?: Piece): string => {
    const { media: m } = p;
    const asset = assetOf(m);
    const start = lane ? sourceStart(p) : startOf(p);
    const fade = { duration: time(p.fade, t.fps) };
    const children: string[] = [];
    if (!sameRate(m.fps, t.fps)) {
      // Without this, 23.98 in 24 (for example) would be sped up to fit.
      const rate = SOURCE_RATES.find((r) => Math.abs(Number(r) - toNumber(m.fps)) < 0.006);
      children.push(element("conform-rate", { scaleEnabled: 0, srcFrameRate: rate ?? null }));
    }
    if (p.fill) children.push(element("adjust-conform", { type: "fill" }));
    // Filled to the frame's height, the file is wider than the frame: moving it by (0.5 - frameX) of its width puts the
    // kept part in the middle. FCPXML positions are a percentage of the frame's height (Apple's FCPXML reference).
    const moved = p.fill && Math.abs(p.frameX - 0.5) > 0.0005;
    // A push in or pull out: the scale keyframed from the piece's first frame to its end, in the clip's own time.
    const [from, to] = p.motion === "out" ? [MOTION_SCALE[1], MOTION_SCALE[0]] : MOTION_SCALE;
    const scale = (v: number) => `${v} ${v}`;
    const keys: [bigint, number][] = p.motion ? [[0n, from], [p.duration, to]] : zoomKeys(p);
    if (moved || keys.length || p.punchIn)
      children.push(
        element(
          "adjust-transform",
          { ...(moved && { position: `${((0.5 - p.frameX) * (m.width / m.height) * 100).toFixed(3)} 0` }), ...(keys.length ? { scale: scale(keys[0]![1]) } : p.punchIn && { scale: scale(PUNCH_SCALE) }) },
          keys.length
            ? [
                element("param", { name: "scale", value: scale(keys[0]![1]) }, [
                  element("keyframeAnimation", {}, keys.map(([at, v]) => element("keyframe", { time: toFcpxmlTime(add(start, framesToSeconds(at, t.fps))), value: scale(v), curve: "linear" }))),
                ]),
              ]
            : [],
        ),
      );
    // Final Cut Pro goes by the file and ignores srcEnable: a clip without its own sound played the camera sound until
    // its volume was all the way down (13.0.1, 2026-12-17).
    const level = !m.audioChannels ? SILENT : m.gainDb ? `${m.gainDb}dB` : "0dB";
    const fades = p.fade > 0n && level !== SILENT;
    if (fades || level !== "0dB") {
      children.push(
        element(
          "adjust-volume",
          { amount: level },
          fades ? [element("param", { name: "amount", value: level }, [element("fadeIn", { type: "linear", ...fade }), element("fadeOut", { type: "linear", ...fade })])] : [],
        ),
      );
    }
    for (const song of songs.filter((x) => x.host === p)) {
      // Connected clips are placed in the parent's own time: its start in the file is where the piece begins.
      const offset = toFcpxmlTime(add(start, framesToSeconds(song.m.at - p.offset, t.fps)));
      children.push(element("asset-clip", { ref: song.id, lane: -1, offset, name: basename(song.m.path, extname(song.m.path)), start: time(song.m.start, t.fps), duration: time(song.m.duration, t.fps), audioRole: "music" }, songVolume(song.m, t)));
    }
    // B-roll, connected above (lane 1) the piece playing where it starts, in that piece's own time like the songs.
    if (!lane) for (const v of (t.overlays ?? []).filter(within(p))) children.push(clip(v, 1, p));
    // Titles above the B-roll (lane 2), placed the same way.
    if (!lane) for (const v of (t.titles ?? []).filter(within(p))) children.push(clip(v, 2, p));
    if (!lane) {
      const offset = (at: bigint) => toFcpxmlTime(add(start, framesToSeconds(at - p.offset, t.fps)));
      for (const { id, s } of sounds.filter((x) => x.host === p))
        children.push(element("asset-clip", { ref: id, lane: -2, offset: offset(s.at), name: basename(s.path, extname(s.path)), start: "0s", duration: time(s.duration, t.fps), audioRole: "effects" }, s.gainDb ? [element("adjust-volume", { amount: `${s.gainDb}dB` })] : []));
      for (const { c, i } of captions.filter((x) => x.host === p)) children.push(title(c, i, basicTitle(), offset(c.at), t));
    }
    for (const mk of p.markers) {
      children.push(
        element("marker", {
          start: toFcpxmlTime(add(start, framesToSeconds(mk.at, t.fps))),
          duration: toFcpxmlTime(frameDuration(t.fps)),
          value: mk.title,
          // A to-do marker in Final Cut Pro.
          completed: mk.review ? 0 : null,
          note: mk.note,
        }),
      );
    }
    return element(
      "asset-clip",
      {
        ref: asset.id,
        name: basename(m.path, extname(m.path)),
        ...(lane && host ? { lane, offset: toFcpxmlTime(add(startOf(host), framesToSeconds(p.offset - host.offset, t.fps))) } : { offset: time(p.offset, t.fps) }),
        start: toFcpxmlTime(start),
        duration: time(p.duration, t.fps),
        format: asset.format,
        tcFormat: m.dropFrame ? "DF" : "NDF",
        // A clip the cut plays without its own sound, for importers that go by the file but read this (OpenChatCut
        // played the camera sound over the music); Final Cut Pro needs the volume above.
        srcEnable: m.audioChannels ? null : "video",
        audioRole: m.audioChannels ? (p.ambient ? "effects" : "dialogue") : null,
      },
      children,
    );
  };

  // Final Cut Pro's own Cross Dissolve, as its exported FCPXML refers to it.
  let dissolveRef: string | null = null;
  const crossDissolve = (offset: bigint, duration: bigint) => {
    if (!dissolveRef) {
      dissolveRef = `r${resources.length + 1}`;
      resources.push(element("effect", { id: dissolveRef, name: "Cross Dissolve", uid: "FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265" }));
    }
    return element("transition", { name: "Cross Dissolve", offset: time(offset, t.fps), duration: time(duration, t.fps) }, [element("filter-video", { ref: dissolveRef, name: "Cross Dissolve" })]);
  };
  const dissolve = (p: Piece) => crossDissolve(p.offset - p.dissolveIn / 2n, p.dissolveIn);
  // The cut's end fades to black (REPORT-RESOLVE: the preview did, the timeline stopped on a full frame): a dissolve
  // with nothing after it, over the last second (at most half the last piece).
  const last = t.pieces.at(-1);
  const endFade = last ? [secondsToFrames(fromSecondsFloat(END_FADE_SEC), t.fps), last.duration / 2n].reduce((a, b) => (b < a ? b : a)) : 0n;
  const pieces = t.pieces.flatMap((p) => (p.dissolveIn ? [dissolve(p), clip(p)] : [clip(p)]));
  const spine = element("spine", {}, [...pieces, ...(endFade > 0n ? [crossDissolve(t.duration - endFade, endFade)] : [])]);
  const sequence = element("sequence", { format: sequenceFormat, duration: time(t.duration, t.fps), tcStart: "0s", tcFormat: "NDF", audioLayout: "stereo", audioRate: "48k" }, [spine]);
  const event = element("event", { name: t.name }, [element("project", { name: t.name }, [sequence])]);
  const root = element("fcpxml", { version: versionFor(assets.keys()) }, [element("resources", {}, resources), element("library", {}, [event])]);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n\n${root}\n`;
}

const rgba = (hex: string) => `${[1, 3, 5].map((i) => +(parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4)).join(" ")} 1`;

/**
 * A caption as Final Cut Pro's own Basic Title, so the editor draws it and it can be retyped there: each part in its
 * colour and size, outlined in black. A title springs up as it appears: its size, a fifth larger, its size. It starts at
 * its own size because DaVinci Resolve 21 keeps only a title's first keyframe (springing up from 0.3 left it at a third).
 */
function title(c: TimelineCaption, i: number, ref: string, offset: string, t: Timeline): string {
  const style = (k: number) => `ts${i + 1}-${k + 1}`;
  // Sizes are for a frame 1080 high, whatever the timeline's.
  const size = (scale: number) => +((c.size * 1080 * scale) / 100).toFixed(1);
  const at = (sec: number) => toFcpxmlTime(framesToSeconds(secondsToFrames(fromSecondsFloat(sec), t.fps), t.fps));
  const spring = c.pop && toNumber(framesToSeconds(c.duration, t.fps)) > 0.6;
  return element("title", { ref, lane: c.kind === "subtitle" ? 3 : 4, offset, name: c.runs.map((r) => r.text).join(""), start: "0s", duration: toFcpxmlTime(framesToSeconds(c.duration, t.fps)), role: c.kind === "subtitle" ? "titles.subtitles" : "titles.titles" }, [
    `<text>${c.runs.map((r, k) => `<text-style ref="${style(k)}">${escape(r.text)}</text-style>`).join("")}</text>`,
    ...c.runs.map((r, k) =>
      element("text-style-def", { id: style(k) }, [
        element("text-style", { font: c.font, fontSize: size(r.scale), fontColor: rgba(r.color), bold: 1, strokeColor: "0 0 0 1", strokeWidth: -8, shadowColor: "0 0 0 0.6", shadowOffset: "4 315", alignment: "center" }),
      ]),
    ),
    element("adjust-transform", { position: `0 ${c.y}` }, spring
      ? [element("param", { name: "scale", value: "1 1" }, [element("keyframeAnimation", {}, ([[0, 1], [0.12, 1.2], [0.32, 1]] as const).map(([s, v]) => element("keyframe", { time: at(s), value: `${v} ${v}`, curve: "linear" })))])]
      : []),
  ]);
}

/**
 * A song's level, and the bed's fades as volume keyframes in the song's own time (from its `start`), like the teaser's
 * zoom: DaVinci Resolve 20 showed no fade from <fadeIn>/<fadeOut> on these clips (EP2 v3), and did import keyframes.
 */
function songVolume(m: TimelineMusic, t: Timeline): string[] {
  if (!m.gainDb && !m.fadeIn && !m.fadeOut && !m.levels) return [];
  const amount = `${m.gainDb}dB`;
  const at = (frames: bigint) => toFcpxmlTime(framesToSeconds(m.start + frames, t.fps));
  const key = (frames: bigint, value: string) => element("keyframe", { time: at(frames), value, curve: "linear" });
  const level = (frames: bigint) => `${Math.round(levelAt(m, frames) * 100) / 100}dB`;
  const [from, to] = [m.fadeIn ?? -1n, m.duration - (m.fadeOut ?? -1n)];
  const keys = [
    ...(m.fadeIn ? [key(0n, SILENT), key(from, level(from))] : []),
    ...(m.levels ?? []).filter((l) => l.at > from && l.at < to).map((l) => key(l.at, level(l.at))),
    ...(m.fadeOut ? [key(to, level(to)), key(m.duration, SILENT)] : []),
  ];
  return [element("adjust-volume", { amount }, keys.length ? [element("param", { name: "amount", value: amount }, [element("keyframeAnimation", {}, keys)])] : [])];
}

/** The level a fade starts or ends at, and of a clip played without its own sound. */
const SILENT = "-96dB";

/** A keyword or rating over part of a clip, in the clip's own frames from its first. */
export interface Mark {
  value: string;
  start: bigint;
  duration: bigint;
  note?: string;
}
export interface EventClip {
  media: ExportMedia;
  keywords: Mark[];
  /** value "favorite" or "reject". */
  ratings: Mark[];
}

/**
 * Clips in a Final Cut Pro event (no project): each a whole asset-clip with keyword and rating ranges, which Final Cut
 * shows as keyword collections and favourite / rejected ranges (`siftcut organize`).
 */
export function toEventFcpxml(name: string, clips: EventClip[]): string {
  const time = (frames: bigint, fps: Rational) => toFcpxmlTime(framesToSeconds(frames, fps));
  const resources: string[] = [];
  const formats = new Map<string, string>();
  const items = clips.map(({ media: m, keywords, ratings }) => {
    const attributes = { frameDuration: toFcpxmlTime(frameDuration(m.fps)), width: m.width, height: m.height, colorSpace: COLOR_SPACES[m.color] };
    const key = JSON.stringify(attributes);
    if (!formats.has(key)) {
      formats.set(key, `r${resources.length + 1}`);
      resources.push(element("format", { id: formats.get(key)!, ...attributes }));
    }
    const format = formats.get(key)!;
    const id = `r${resources.length + 1}`;
    const start = time(m.startFrame, m.fps);
    const duration = time(m.frames, m.fps);
    const audio: Attributes = m.audioChannels ? { hasAudio: 1, audioSources: 1, audioChannels: m.audioChannels, audioRate: m.audioRate } : {};
    resources.push(element("asset", { id, name: basename(m.path, extname(m.path)), start, duration, hasVideo: 1, format, videoSources: 1, ...audio }, [element("media-rep", { kind: "original-media", src: pathToFileURL(m.path).href })]));
    const range = (k: Mark) => ({ start: time(m.startFrame + k.start, m.fps), duration: time(k.duration, m.fps) });
    return element("asset-clip", { ref: id, name: basename(m.path, extname(m.path)), start, duration, format }, [
      ...keywords.map((k) => element("keyword", { ...range(k), value: k.value.replace(/,/g, " "), note: k.note ?? null })),
      ...ratings.map((k) => element("rating", { ...range(k), value: k.value, note: k.note ?? null })),
    ]);
  });
  const root = element("fcpxml", { version: versionFor(clips.map((c) => c.media)) }, [element("resources", {}, resources), element("event", { name }, items)]);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n\n${root}\n`;
}
