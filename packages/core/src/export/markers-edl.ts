import { formatTimecode, type Timeline } from "./timeline.ts";

/**
 * The timeline's markers as an EDL that DaVinci Resolve adds onto a timeline it already has (Media Pool, right-click
 * the timeline → Timelines → Import → Timeline Markers from EDL). Resolve 21 reads no markers from FCPXML at all
 * (REPORT-RESOLVE-2), so this is how they reach the FCPXML timeline, with their colours. Each marker is an event at
 * its record frame (from 00:00:00:00, like the FCPXML), followed by Resolve's own marker line: the note, then `|C:`
 * colour, `|M:` name, `|D:` length in frames, exactly as Resolve 21.2.1 exports it and reads it back into Notes
 * (REPORT-RESOLVE-3: 38/38 and 164/164 markers, colours and frames right). Resolve keeps one marker per frame: one that would land on a used frame moves to the
 * next free one. Null when there are no markers.
 */
export function toMarkersEdl(t: Timeline): string | null {
  const tc = (f: bigint) => formatTimecode(f, t.fps, false);
  const clean = (text: string) => text.replace(/[|\r\n]+/g, " ").trim();
  const events = placedMarkers(t).map(({ frame, color, title, note }, i) =>
    [
      `${String(i + 1).padStart(3, "0")}  001      V     C        ${tc(frame)} ${tc(frame + 1n)} ${tc(frame)} ${tc(frame + 1n)}  `,
      `${clean(note)} |C:ResolveColor${color} |M:${clean(title)} |D:1`,
      "",
    ].join("\n"),
  );
  return events.length ? [`TITLE: ${clean(t.name)}`, `FCM: NON-DROP FRAME`, "", ...events].join("\n") : null;
}

/** Every marker at its own frame, in order, with the colour as Resolve names it. */
export function placedMarkers(t: Timeline): { frame: bigint; color: string; title: string; note: string }[] {
  if (t.duration <= 0n) return [];
  const markers = t.pieces
    .flatMap((p) => p.markers.map((mk) => ({ mk, at: p.offset + mk.at })))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .slice(0, Number(t.duration));
  let next = 0n;
  return markers.map(({ mk, at }, i) => {
    // Reserve one frame for each later marker, even when all land on the last frame.
    const latest = t.duration - BigInt(markers.length - i);
    const frame = at > latest ? latest : at < next ? next : at;
    next = frame + 1n;
    const color = mk.color || (mk.review ? "RED" : "GREEN");
    return { frame, color: color[0] + color.slice(1).toLowerCase(), title: mk.title, note: mk.note ?? "" };
  });
}
