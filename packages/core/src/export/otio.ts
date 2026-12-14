import { basename, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { framesToSeconds, mul, sub, toNumber, type Rational } from "../time/rational.ts";
import type { ExportMedia, Piece, Timeline, TimelineMarker } from "./timeline.ts";

/**
 * OpenTimelineIO (.otio): one video and one audio track. It has no audio fades, so every cut gets a dissolve as long
 * as a fade on each side, wherever both files have the extra frames it needs. Check changes with
 * scripts/reference/check_exports.py.
 */

const time = (value: bigint, fps: Rational) => ({ OTIO_SCHEMA: "RationalTime.1", rate: toNumber(fps), value: Number(value) });
const range = (start: ReturnType<typeof time>, duration: ReturnType<typeof time>) => ({ OTIO_SCHEMA: "TimeRange.1", start_time: start, duration });
const nominal = (fps: Rational) => Math.round(toNumber(fps));

/**
 * Where a clip (or a marker on it) is in its file, the way DaVinci Resolve reads and writes OTIO: at the timeline's
 * rate, the file's start timecode relabelled at the timeline's nominal rate (02:30:57:16 at 25 fps is 9057 × 24 + 16 ×
 * 24/25 at 23.976), plus the file's own frames counted one for one. With the file's real rate (as OTIO itself means
 * it), Resolve put 25 fps clips seconds away from where they are and lost 12 of 14 (REPORT-RESOLVE-2). The same as the
 * file's frame number when the rates match.
 */
const sourceTime = (m: ExportMedia, frames: bigint, fps: Rational) => ({ OTIO_SCHEMA: "RationalTime.1", rate: toNumber(fps), value: (Number(m.startFrame) * nominal(fps)) / nominal(m.fps) + Number(frames) });

function mediaReference(m: ExportMedia) {
  return {
    OTIO_SCHEMA: "ExternalReference.1",
    name: basename(m.path),
    metadata: {},
    available_range: range(time(m.startFrame, m.fps), time(m.frames, m.fps)),
    available_image_bounds: null,
    target_url: pathToFileURL(m.path).href,
  };
}

export function toOtio(t: Timeline): string {
  const marker = (p: Piece, mk: TimelineMarker) => {
    // Markers are in source time, like the clip's source_range. Resolve reads the note from its own metadata, not
    // from `comment` (its own OTIO export, REPORT-RESOLVE-2).
    return {
      OTIO_SCHEMA: "Marker.2",
      name: mk.title,
      metadata: { siftcut: { review: mk.review }, Resolve_OTIO: { Keywords: [], Note: mk.note } },
      marked_range: range(sourceTime(p.media, p.sourceFrame + mk.at, t.fps), time(1n, t.fps)),
      color: mk.color ?? (mk.review ? "RED" : "GREEN"),
      comment: mk.note,
    };
  };
  const clip = (p: Piece, kind: "Video" | "Audio") => ({
    OTIO_SCHEMA: "Clip.2",
    name: basename(p.media.path, extname(p.media.path)),
    metadata: {},
    source_range: range(sourceTime(p.media, p.sourceFrame, t.fps), time(p.duration, t.fps)),
    effects: [],
    // Only on the video clips, so each one shows up once.
    markers: kind === "Video" ? p.markers.map((mk) => marker(p, mk)) : [],
    enabled: true,
    media_references: { DEFAULT_MEDIA: mediaReference(p.media) },
    active_media_reference_key: "DEFAULT_MEDIA",
  });
  const gap = (p: Piece) => ({
    OTIO_SCHEMA: "Gap.1",
    name: "",
    metadata: {},
    source_range: range(time(0n, t.fps), time(p.duration, t.fps)),
    effects: [],
    markers: [],
    enabled: true,
  });

  const seconds = (frames: bigint) => toNumber(framesToSeconds(frames, t.fps));
  const crossfade = (a: Piece, b: Piece | undefined) => {
    if (!b || !a.fade || !b.fade) return [];
    const used = framesToSeconds(a.duration, t.fps);
    const left = sub(framesToSeconds(a.media.frames - a.sourceFrame, a.media.fps), used);
    const before = framesToSeconds(b.sourceFrame, b.media.fps);
    if (toNumber(left) < seconds(b.fade) || toNumber(before) < seconds(a.fade)) return [];
    return [
      {
        OTIO_SCHEMA: "Transition.1",
        name: "Cross Fade",
        metadata: {},
        in_offset: time(a.fade, t.fps),
        out_offset: time(b.fade, t.fps),
        transition_type: "SMPTE_Dissolve",
      },
    ];
  };

  // A planned picture dissolve (a montage's change of place, or a quiet passage), centred on the cut.
  const dissolve = (frames: bigint) => ({
    OTIO_SCHEMA: "Transition.1",
    name: "Cross Dissolve",
    metadata: {},
    in_offset: time(frames / 2n, t.fps),
    out_offset: time(frames / 2n, t.fps),
    transition_type: "SMPTE_Dissolve",
  });

  // A montage's songs, each at its place on the audio track; gaps where none plays, so the tracks match.
  const silence = (frames: bigint) => ({ OTIO_SCHEMA: "Gap.1", name: "", metadata: {}, source_range: range(time(0n, t.fps), time(frames, t.fps)), effects: [], markers: [], enabled: true });
  const songs = (all: NonNullable<Timeline["music"]>) => {
    let at = 0n;
    const out: object[] = [];
    for (const m of [...all].sort((a, b) => (a.at < b.at ? -1 : 1))) {
      if (m.at > at) out.push(silence(m.at - at));
      out.push({
        OTIO_SCHEMA: "Clip.2",
        name: basename(m.path, extname(m.path)),
        // OTIO has no standard volume: the level is noted for the editor (Resolve does not read it).
        metadata: m.gainDb ? { siftcut: { gainDb: m.gainDb } } : {},
        source_range: range(time(m.start, t.fps), time(m.duration, t.fps)),
        effects: [],
        markers: [],
        enabled: true,
        media_references: {
          DEFAULT_MEDIA: { OTIO_SCHEMA: "ExternalReference.1", name: basename(m.path), metadata: {}, available_range: range(time(0n, t.fps), time(m.available, t.fps)), available_image_bounds: null, target_url: pathToFileURL(m.path).href },
        },
        active_media_reference_key: "DEFAULT_MEDIA",
      });
      at = m.at + m.duration;
    }
    if (at < t.duration) out.push(silence(t.duration - at));
    return out;
  };

  // A montage's audio track holds its songs; a cut with the clips' own sound (and a teaser's song) has them on A1, the
  // song on A2.
  const ownSound = t.pieces.some((p) => p.media.audioChannels > 0);
  const track = (kind: "Video" | "Audio") => ({
    OTIO_SCHEMA: "Track.1",
    name: kind === "Video" ? "V1" : "A1",
    metadata: {},
    source_range: null,
    effects: [],
    markers: [],
    enabled: true,
    children:
      kind === "Audio" && t.music && !ownSound
        ? songs(t.music)
        : t.pieces.flatMap((p, i): object[] =>
            kind === "Video"
              ? [...(p.dissolveIn ? [dissolve(p.dissolveIn)] : []), clip(p, kind)]
              : p.media.audioChannels ? [clip(p, kind), ...crossfade(p, t.pieces[i + 1])] : [gap(p)],
          ),
    kind,
  });

  // B-roll on V2: each at its place, gaps between.
  const broll = (all: Piece[]) => {
    let at = 0n;
    const out: object[] = [];
    for (const v of all) {
      if (v.offset > at) out.push(silence(v.offset - at));
      out.push(clip(v, "Video"));
      at = v.offset + v.duration;
    }
    if (at < t.duration) out.push(silence(t.duration - at));
    return out;
  };

  const timeline = {
    OTIO_SCHEMA: "Timeline.1",
    name: t.name,
    metadata: { siftcut: { width: t.width, height: t.height } },
    global_start_time: time(0n, t.fps),
    tracks: {
      OTIO_SCHEMA: "Stack.1",
      name: "tracks",
      metadata: {},
      source_range: null,
      effects: [],
      markers: [],
      enabled: true,
      children: [
        track("Video"),
        ...(t.overlays?.length ? [{ OTIO_SCHEMA: "Track.1", name: "V2", metadata: {}, source_range: null, effects: [], markers: [], enabled: true, children: broll(t.overlays), kind: "Video" }] : []),
        ...(t.titles?.length ? [{ OTIO_SCHEMA: "Track.1", name: "V3", metadata: {}, source_range: null, effects: [], markers: [], enabled: true, children: broll(t.titles), kind: "Video" }] : []),
        track("Audio"),
        ...(t.music && ownSound ? [{ OTIO_SCHEMA: "Track.1", name: "A2", metadata: {}, source_range: null, effects: [], markers: [], enabled: true, children: songs(t.music), kind: "Audio" }] : []),
      ],
    },
  };
  return `${JSON.stringify(timeline, null, 2)}\n`;
}
