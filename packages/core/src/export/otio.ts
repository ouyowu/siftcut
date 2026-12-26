import { basename, extname } from "node:path";
import { add, eq, framesToSeconds, mul, rat, secondsToFrames, sub, toNumber, type Rational } from "../time/rational.ts";
import type { ExportMedia, Piece, Timeline, TimelineMarker } from "./timeline.ts";

/**
 * OpenTimelineIO (.otio): one video and one audio track. It has no audio fades, so every cut gets a dissolve as long
 * as a fade on each side, wherever both files have the extra frames it needs. Check changes with
 * scripts/reference/check_exports.py.
 */

const time = (value: bigint, fps: Rational) => ({ OTIO_SCHEMA: "RationalTime.1", rate: toNumber(fps), value: Number(value) });
const range = (start: ReturnType<typeof time>, duration: ReturnType<typeof time>) => ({ OTIO_SCHEMA: "TimeRange.1", start_time: start, duration });

/**
 * Where a clip (or a marker on it) is in its file, as DaVinci Resolve 21.2.1 reads OTIO when the rates differ: it
 * takes the value minus the file's start timecode (in seconds, at the timeline's rate), drops the fraction, and turns
 * those timeline frames into the nearest frame of the file (REPORT-RESOLVE-3, 28 placements of 14 25 fps clips in a
 * 23.976 timeline fit this). So the value is the start timecode plus the whole timeline frames nearest the wanted
 * offset, plus half a frame to stay clear of the rounding down; about 1 file frame in 24 cannot be reached and lands
 * one off. `extra` is in timeline frames. When the rates match, the file's frame number. Earlier tries: the file's
 * rate (as OTIO itself means it) lost 12 of 14 25 fps clips (REPORT-RESOLVE-2); Resolve's own export (timecode
 * relabelled at the nominal rate, file frames one for one) put them up to 36 s late and dropped 10 of 38 markers.
 */
const sourceTime = (m: ExportMedia, frames: bigint, fps: Rational, extra = 0n) => {
  if (eq(m.fps, fps)) return time(m.startFrame + frames + extra, fps);
  const offset = secondsToFrames(framesToSeconds(frames, m.fps), fps) + extra;
  return { OTIO_SCHEMA: "RationalTime.1", rate: toNumber(fps), value: toNumber(add(mul(framesToSeconds(m.startFrame, m.fps), fps), rat(2n * offset + 1n, 2n))) };
};

function mediaReference(m: ExportMedia) {
  return {
    OTIO_SCHEMA: "ExternalReference.1",
    name: basename(m.path),
    metadata: {},
    available_range: range(time(m.startFrame, m.fps), time(m.frames, m.fps)),
    available_image_bounds: null,
    // A plain path, as Resolve writes it: with a file:// URL a new Resolve project found none of 36 clips (REPORT-RESOLVE-3).
    target_url: m.path,
  };
}

export function toOtio(whole: Timeline): string {
  // OTIO has no volume, so a sound that only lies low under the music would play at full level: it is left out.
  const t: Timeline = { ...whole, pieces: whole.pieces.map((p) => (p.ambient ? { ...p, fade: 0n, media: { ...p.media, audioChannels: 0 } } : p)) };
  const marker = (p: Piece, mk: TimelineMarker) => {
    // Markers are in source time, like the clip's source_range. Resolve reads the note from its own metadata, not
    // from `comment` (its own OTIO export, REPORT-RESOLVE-2).
    return {
      OTIO_SCHEMA: "Marker.2",
      name: mk.title,
      metadata: { siftcut: { review: mk.review }, Resolve_OTIO: { Keywords: [], Note: mk.note } },
      marked_range: range(sourceTime(p.media, p.sourceFrame, t.fps, mk.at), time(1n, t.fps)),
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
          DEFAULT_MEDIA: { OTIO_SCHEMA: "ExternalReference.1", name: basename(m.path), metadata: {}, available_range: range(time(0n, t.fps), time(m.available, t.fps)), available_image_bounds: null, target_url: m.path },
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
