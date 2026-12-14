import { findTakes, type ProgressEvent, type Take } from "@siftcut/core";

const score = (x: number | null) => (x === null ? "  – " : x.toFixed(2));

export async function takesCommand(manifest: string) {
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  reading audio ${e.done}/${e.total} ${e.item ?? ""}`.padEnd(70));
    if (e.type === "stage" && e.stage === "done") process.stderr.write("\n");
  };
  const { takes, takesPath, sentences } = await findTakes(manifest, { onProgress });
  if (!sentences) {
    console.log("No transcripts yet: run `siftcut transcribe` first.");
    return;
  }
  const row = (t: Take) => {
    const s = t.scores;
    const where = `${t.clipId} ${t.sentenceId} ${t.start.toFixed(2)}–${t.end.toFixed(2)}`;
    return `  ${t.rank === 1 ? "★" : " "} ${t.total.toFixed(2)}  complete ${score(s.completeness)}  fluent ${score(s.fluency)}  audio ${score(s.audio)}  picture ${score(s.picture)}  ${where}\n        ${t.reason}`;
  };
  for (const g of takes.groups) {
    const note = g.reviewReason === "close" ? "  [check: too close to call]" : g.reviewReason === "no_complete_take" ? "  [check: no complete take]" : "";
    console.log(`\n${g.id}  "${g.line}"${note}`);
    for (const t of [g.best, ...g.alternatives]) console.log(row(t));
  }
  console.log(`\n${takes.groups.length} repeated lines in ${sentences} sentences, ${takes.groups.filter((g) => g.review).length} to check. ${takesPath}`);
}
