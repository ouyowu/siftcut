import { formatTimecode, type MarkerColor, type Timeline } from "./timeline.ts";

/**
 * The timeline's markers as an EDL that DaVinci Resolve adds onto a timeline it already has (Media Pool, right-click
 * the timeline → Timelines → Import → Timeline Markers from EDL). Resolve 21 reads no markers from FCPXML at all
 * (REPORT-RESOLVE-2), so this is how they reach the FCPXML timeline, with their colours. Each marker is an event at
 * its record frame (from 00:00:00:00, like the FCPXML), followed by Resolve's own marker line: the note, then `|C:`
 * colour, `|M:` name, `|D:` length in frames, exactly as Resolve 21.2.1 exports it and reads it back into Notes
 * (REPORT-RESOLVE-3: 38/38 and 164/164 markers, colours and frames right). Resolve keeps one marker per frame: one that would land on a used frame moves to the
 * next free one. Null when there are no markers.
 */
const RESOLVE_COLOR: Record<MarkerColor, string> = {
  RED: "ResolveColorRed",
  YELLOW: "ResolveColorYellow",
  GREEN: "ResolveColorGreen",
  CYAN: "ResolveColorCyan",
  BLUE: "ResolveColorBlue",
  PURPLE: "ResolveColorPurple",
  PINK: "ResolveColorPink",
};

export function toMarkersEdl(t: Timeline): string | null {
  const used = new Set<bigint>();
  const events = t.pieces
    .flatMap((p) => p.markers.map((mk) => ({ mk, at: p.offset + mk.at })))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map(({ mk, at }, i) => {
      let frame = at;
      while (used.has(frame)) frame += 1n;
      used.add(frame);
      const tc = (f: bigint) => formatTimecode(f, t.fps, false);
      const clean = (text: string) => text.replace(/[|\r\n]+/g, " ").trim();
      return [
        `${String(i + 1).padStart(3, "0")}  001      V     C        ${tc(frame)} ${tc(frame + 1n)} ${tc(frame)} ${tc(frame + 1n)}  `,
        `${clean(mk.note ?? "")} |C:${RESOLVE_COLOR[mk.color ?? (mk.review ? "RED" : "GREEN")]} |M:${clean(mk.title)} |D:1`,
        "",
      ].join("\n");
    });
  return events.length ? [`TITLE: ${t.name}`, `FCM: NON-DROP FRAME`, "", ...events].join("\n") : null;
}
