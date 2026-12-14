import type { Manifest } from "../manifest/schema.ts";
import type { Transcript } from "../transcribe/schema.ts";
import type { ClipSummary } from "./schema.ts";

const clock = (sec: number) => {
  const tenths = Math.round(sec * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
};
/** Texts come from speech recognition and an AI: keep them on one line and free of Markdown and HTML. */
const plain = (text: string) => text.replace(/\s+/g, " ").replace(/[\\`*_[\]<>#|]/g, "\\$&");

/** report.md: what is in the footage, so nobody has to scrub through it. */
/** "0:04–0:09 long · harbour at dusk · boats come in" */
export const shotText = (s: ClipSummary["shots"][number]) => `${clock(s.start)}–${clock(s.end)} ${s.framing} · ${plain(s.subject)}${s.action ? ` · ${plain(s.action)}` : ""}`;

export function materialReport(manifest: Manifest, transcripts: ReadonlyMap<string, Transcript>, summaries: ReadonlyMap<string, ClipSummary>): string {
  const candidates = manifest.clips.filter((c) => c.status === "candidate");
  const rejected = manifest.clips.filter((c) => c.status === "rejected");
  const lines = ["# Footage report", "", `${candidates.filter((c) => summaries.has(c.id)).length} of ${candidates.length} clips summarised. Written by the AI director; times are minutes:seconds in each clip.`, ""];
  for (const clip of candidates) {
    const s = summaries.get(clip.id);
    lines.push(`## ${plain(clip.relPath)} (${clock(clip.durationSec)})`, "", s ? plain(s.summary) : "No summary yet.", "");
    const part = (p: ClipSummary["dropped"][number], score?: number) => {
      const text = (transcripts.get(clip.id)?.sentences ?? []).filter((x) => p.sentenceIds.includes(x.id)).map((x) => x.text).join(" ");
      return `- ${clock(p.start)}–${clock(p.end)}${score === undefined ? "" : ` (${score.toFixed(2)})`}: ${plain(p.reason)}${text ? ` “${plain(text)}”` : ""}`;
    };
    if (s?.usable.length) lines.push("Usable:", "", ...s.usable.map((p) => part(p, p.score)), "");
    if (s?.dropped.length) lines.push("Not used:", "", ...s.dropped.map((p) => part(p)), "");
    if (s?.shots.length) lines.push("Shots:", "", ...s.shots.map((x) => `- ${shotText(x)}`), "");
  }
  if (rejected.length) lines.push("## Rejected by scan", "", ...rejected.map((c) => `- ${plain(c.relPath)}: ${c.rejectReasons.join(", ")}`), "");
  return lines.join("\n");
}
