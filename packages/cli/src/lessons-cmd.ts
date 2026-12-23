import { lessonRecord, lessonsPath, readLessons, retireLessons } from "@siftcut/core";

/** `siftcut lessons`: what the AI director is told from earlier films, and the way to take a lesson back. */
export async function lessonsCommand(opts: { retire?: string[]; lang?: string }) {
  const zh = opts.lang === "zh";
  if (opts.retire?.length) await retireLessons(opts.retire);
  const active = (await readLessons()).lessons.filter((l) => !l.retiredAt);
  if (!active.length) return console.log(zh ? "还没有经验规则。剪完一条片、跑过 siftcut compare 之后，让 AI 导演提出来，你同意了才会保存。" : "No lessons yet. After you finish a film and run siftcut compare, ask the AI director for them; only what you agree to is saved.");
  for (const kind of [...new Set(active.map((l) => l.kind))]) {
    console.log(`\n${kind}`);
    for (const l of active.filter((x) => x.kind === kind)) {
      const r = lessonRecord(l);
      console.log(`  ${l.id}  ${l.rule}`);
      console.log(zh ? `      来自 ${l.project}：${l.because}` : `      from ${l.project}: ${l.because}`);
      if (r)
        console.log(
          zh
            ? `      ${r.films} 条片：按它选的 ${r.chosen.planned} 个镜头留下 ${r.chosen.kept} 个，其他镜头 ${r.others.planned} 个留下 ${r.others.kept} 个${r.undone ? "。比其他镜头更常被你去掉，考虑停用" : ""}`
            : `      ${r.films} film${r.films === 1 ? "" : "s"}: ${r.chosen.kept} of ${r.chosen.planned} shots it chose stayed, of the others ${r.others.kept} of ${r.others.planned}${r.undone ? ". You take its shots out more often than others: consider retiring it" : ""}`,
        );
    }
  }
  console.log(`\n${lessonsPath()}`);
}
