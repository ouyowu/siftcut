import { basename, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { framesToSeconds, mul, secondsToFrames, toNumber, type Rational } from "../time/rational.ts";
import { escape } from "./fcpxml.ts";
import { formatTimecode, levelAt, type ExportMedia, type Piece, type Timeline, type TimelineMusic } from "./timeline.ts";

/**
 * Final Cut Pro 7 XML (xmeml version 4), the timeline format Adobe Premiere Pro imports (File > Import). Laid out
 * like the FCP 7 XML adapter of OpenTimelineIO (otio-fcp-adapter), which scripts/reference/check_exports.py reads it
 * back with; that adapter is not used directly because it is Python and writes duplicate <rate> elements, audio
 * transitions marked as video and -1 clip ends.
 *
 * Every time inside a clipitem is in sequence frames; only <file> has the file's own rate. Cuts are hard: FCP 7
 * models fades as transitions that overlap the neighbouring clips, which is not checked in Premiere yet.
 * Markers sit on the sequence (Premiere shows them on the timeline ruler) and carry no colour.
 */

function tag(name: string, content: string | string[] | number | bigint | null = null, attributes = ""): string {
  if (content === null) return `<${name}${attributes}/>`;
  if (typeof content === "number" || typeof content === "bigint") return `<${name}${attributes}>${content}</${name}>`;
  if (typeof content === "string") return `<${name}${attributes}>${escape(content)}</${name}>`;
  return `<${name}${attributes}>\n${content.map((c) => c.replace(/^/gm, "  ")).join("\n")}\n</${name}>`;
}

/** An integer timebase, plus NTSC for the x/1.001 rates (23.976, 29.97, 59.94). */
function rate(fps: Rational): string {
  const n = toNumber(fps);
  const timebase = Math.round(n);
  const ntsc = Math.abs(n - (timebase * 1000) / 1001) < Math.abs(n - timebase);
  return tag("rate", [tag("timebase", timebase), tag("ntsc", ntsc ? "TRUE" : "FALSE")]);
}

/** A bed that comes up where nobody is heard, as one clip per level: no ramps, like its fades, which are not written here either. */
function steps(m: TimelineMusic): TimelineMusic[] {
  const turns = (m.levels ?? []).slice(1).flatMap((l, i) => (l.db === m.levels![i]!.db ? [] : [(m.levels![i]!.at + l.at) / 2n]));
  const bounds = [0n, ...turns, m.duration];
  return bounds.slice(1).map((end, i) => {
    const at = bounds[i]!;
    return { ...m, at: m.at + at, start: m.start + at, duration: end - at, gainDb: levelAt(m, (at + end) / 2n), levels: undefined };
  });
}

const videoCharacteristics = (fps: Rational, width: number, height: number) =>
  tag("samplecharacteristics", [rate(fps), tag("width", width), tag("height", height), tag("anamorphic", "FALSE"), tag("pixelaspectratio", "square"), tag("fielddominance", "none")]);
/** FCP 7's Audio Levels filter, as Premiere writes it: the level as a linear gain (1 = 0 dB, up to +12 dB). */
const audioLevel = (db: number) =>
  tag("filter", [
    tag("effect", [
      tag("name", "Audio Levels"),
      tag("effectid", "audiolevels"),
      tag("effectcategory", "audiolevels"),
      tag("effecttype", "audiolevels"),
      tag("mediatype", "audio"),
      tag("parameter", [tag("parameterid", "level"), tag("name", "Level"), tag("valuemin", 0), tag("valuemax", 3.98109), tag("value", (10 ** (db / 20)).toFixed(6))]),
    ]),
  ]);
const audioCharacteristics = (sampleRate: number) => tag("samplecharacteristics", [tag("depth", 16), tag("samplerate", sampleRate)]);

export function toXmeml(t: Timeline): string {
  const frames = (seconds: ReturnType<typeof framesToSeconds>) => {
    const x = mul(seconds, t.fps);
    return x.num / x.den;
  };
  const audioTracks = Math.min(2, Math.max(0, ...t.pieces.map((p) => p.media.audioChannels)));

  const files = new Map<ExportMedia, string>();
  const file = (m: ExportMedia) => {
    const id = files.get(m);
    if (id) return tag("file", null, ` id="${id}"`);
    files.set(m, `file-${files.size + 1}`);
    return tag(
      "file",
      [
        tag("name", basename(m.path)),
        tag("pathurl", `file://localhost${pathToFileURL(m.path).pathname}`),
        rate(m.fps),
        tag("duration", m.frames),
        tag("timecode", [rate(m.fps), tag("string", formatTimecode(m.startFrame, m.fps, m.dropFrame)), tag("frame", m.startFrame), tag("displayformat", m.dropFrame ? "DF" : "NDF")]),
        tag("media", [
          tag("video", [videoCharacteristics(m.fps, m.width, m.height)]),
          ...(m.audioChannels ? [tag("audio", [audioCharacteristics(m.audioRate), tag("channelcount", m.audioChannels)])] : []),
        ]),
      ],
      ` id="${files.get(m)}"`,
    );
  };

  /** Audio channels of a piece that get a clip, one per track. */
  const channels = (p: Piece) => Math.min(p.media.audioChannels, audioTracks);
  const videoId = (i: number) => `clipitem-v${i + 1}`;
  const audioId = (i: number, track: number) => `clipitem-a${track}-${i + 1}`;
  /** Position of piece i among the clips of an audio track. */
  const audioIndex = (i: number, track: number) => t.pieces.slice(0, i + 1).filter((p) => channels(p) >= track).length;

  const clipitem = (p: Piece, i: number, track: number | null, id?: string) => {
    const { media: m } = p;
    // Times in sequence frames: the file's length, rounded down, and where the piece starts in it.
    const length = frames(framesToSeconds(m.frames, m.fps));
    const rounded = secondsToFrames(framesToSeconds(p.sourceFrame, m.fps), t.fps);
    const latest = length - p.duration;
    const sourceIn = rounded > latest ? (latest > 0n ? latest : 0n) : rounded;
    const links = channels(p)
      ? [
          tag("link", [tag("linkclipref", videoId(i)), tag("mediatype", "video"), tag("trackindex", 1), tag("clipindex", i + 1)]),
          ...Array.from({ length: channels(p) }, (_, k) =>
            tag("link", [tag("linkclipref", audioId(i, k + 1)), tag("mediatype", "audio"), tag("trackindex", k + 1), tag("clipindex", audioIndex(i, k + 1)), tag("groupindex", 1)]),
          ),
        ]
      : [];
    return tag(
      "clipitem",
      [
        tag("name", basename(m.path, extname(m.path))),
        tag("enabled", "TRUE"),
        tag("duration", length),
        rate(t.fps),
        tag("start", p.offset),
        tag("end", p.offset + p.duration),
        tag("in", sourceIn),
        tag("out", sourceIn + p.duration),
        file(m),
        ...(track ? [tag("sourcetrack", [tag("mediatype", "audio"), tag("trackindex", track)])] : []),
        ...(track && m.gainDb ? [audioLevel(m.gainDb)] : []),
        ...links,
      ],
      ` id="${id ?? (track ? audioId(i, track) : videoId(i))}"`,
    );
  };

  // A planned picture dissolve, centred on the cut, between the two clipitems.
  const transitionitem = (p: Piece) =>
    tag("transitionitem", [
      rate(t.fps),
      tag("start", p.offset - p.dissolveIn / 2n),
      tag("end", p.offset + p.dissolveIn / 2n),
      tag("alignment", "center"),
      tag("effect", [tag("name", "Cross Dissolve"), tag("effectid", "Cross Dissolve"), tag("effectcategory", "Dissolve"), tag("effecttype", "transition"), tag("mediatype", "video")]),
    ]);
  const video = tag("track", t.pieces.flatMap((p, i) => (p.dissolveIn ? [transitionitem(p), clipitem(p, i, null)] : [clipitem(p, i, null)])));
  // A montage's songs, one track per channel like the clips' sound, each at its place in the sequence. A file is
  // described once, then referred to by its id.
  const songFiles = new Map<string, string>();
  const songTracks = (songs: NonNullable<Timeline["music"]>) => {
    const all = songs.flatMap(steps);
    return Array.from({ length: Math.max(...all.map((m) => m.channels)) }, (_, k) =>
      tag(
        "track",
        all.flatMap((m, n) => {
          if (m.channels <= k) return [];
          const known = songFiles.get(m.path);
          if (!known) songFiles.set(m.path, `file-music-${songFiles.size + 1}`);
          const id = songFiles.get(m.path)!;
          const fileTag = known
            ? tag("file", null, ` id="${id}"`)
            : tag(
                "file",
                [
                  tag("name", basename(m.path)),
                  tag("pathurl", `file://localhost${pathToFileURL(m.path).pathname}`),
                  rate(t.fps),
                  tag("duration", m.available),
                  tag("media", [tag("audio", [audioCharacteristics(m.sampleRate), tag("channelcount", m.channels)])]),
                ],
                ` id="${id}"`,
              );
          return [
            tag(
              "clipitem",
              [
                tag("name", basename(m.path, extname(m.path))),
                tag("enabled", "TRUE"),
                tag("duration", m.available),
                rate(t.fps),
                tag("start", m.at),
                tag("end", m.at + m.duration),
                tag("in", m.start),
                tag("out", m.start + m.duration),
                fileTag,
                tag("sourcetrack", [tag("mediatype", "audio"), tag("trackindex", k + 1)]),
                ...(m.gainDb ? [audioLevel(m.gainDb)] : []),
              ],
              ` id="clipitem-music-${n + 1}-${k + 1}"`,
            ),
          ];
        }),
      ),
    );
  };
  // The clips' own sound, then the songs (a montage has only songs; a teaser's song comes after the clips' tracks).
  const audio = [
    ...Array.from({ length: audioTracks }, (_, k) => tag("track", t.pieces.flatMap((p, i) => (channels(p) > k ? [clipitem(p, i, k + 1)] : [])))),
    ...(t.music ? songTracks(t.music) : []),
  ];
  // B-roll on a second video track, picture only.
  const overlayTrack = t.overlays?.length ? [tag("track", t.overlays.map((v, n) => clipitem(v, n, null, `clipitem-broll-${n + 1}`)))] : [];
  // Titles on a third, above it (an empty second track keeps them there when there is no B-roll).
  const titleTrack = t.titles?.length ? [...(overlayTrack.length ? [] : [tag("track", [])]), tag("track", t.titles.map((v, n) => clipitem(v, n, null, `clipitem-title-${n + 1}`)))] : [];
  const markers = t.pieces.flatMap((p) => p.markers.map((mk) => tag("marker", [tag("comment", mk.note), tag("name", mk.title), tag("in", p.offset + mk.at), tag("out", -1)])));

  const sequence = tag(
    "sequence",
    [
      tag("name", t.name),
      tag("duration", t.duration),
      rate(t.fps),
      tag("timecode", [rate(t.fps), tag("string", "00:00:00:00"), tag("frame", 0), tag("displayformat", "NDF")]),
      tag("media", [
        tag("video", [tag("format", [videoCharacteristics(t.fps, t.width, t.height)]), video, ...overlayTrack, ...titleTrack]),
        tag("audio", [tag("numOutputChannels", 2), tag("format", [audioCharacteristics(48000)]), ...audio]),
      ]),
      ...markers,
    ],
    ` id="sequence-1"`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n${tag("xmeml", [sequence], ` version="4"`)}\n`;
}
