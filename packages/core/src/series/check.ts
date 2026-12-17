import type { Manifest } from "../manifest/schema.ts";
import type { CutPlan } from "../plan/schema.ts";
import type { Catalog, Episode, SeriesPlan } from "./schema.ts";

export interface SeriesProblem {
  at: string;
  message: string;
}

/** Every clip has one place, or a reason to have none, and each episode keeps the order its kind promises. */
export function checkSeries(plan: Pick<SeriesPlan, "episodes" | "unused">, catalog: Catalog): { problems: SeriesProblem[]; warnings: string[] } {
  const problems: SeriesProblem[] = [];
  const warnings: string[] = [];
  const clips = new Map(catalog.clips.map((c, i) => [c.id, { ...c, i }]));
  const place = new Map<string, string>();
  const put = (id: string, at: string) => {
    if (!clips.has(id)) return problems.push({ at, message: `no clip "${id}" in the catalogue` });
    if (place.has(id)) return problems.push({ at, message: `${id} is already in ${place.get(id)}: a clip has one place` });
    return place.set(id, at);
  };
  const ids = new Set<string>();
  plan.episodes.forEach((e, n) => {
    if (ids.has(e.id)) problems.push({ at: `episodes[${n}]`, message: `the id "${e.id}" is used twice` });
    ids.add(e.id);
    const titles = new Set<string>();
    let last = -1;
    let minutes = 0;
    e.sections.forEach((s, k) => {
      const at = `${e.id}, section ${k + 1} "${s.title}"`;
      if (titles.has(s.title)) problems.push({ at, message: "another section of this episode has the same title: a subject is told in one go" });
      titles.add(s.title);
      for (const id of s.clips) put(id, at);
      const known = s.clips.flatMap((id) => clips.get(id) ?? []);
      minutes += known.reduce((sum, c) => sum + c.durationSec, 0) / 60;
      if (e.kind === "journey" && known.length) {
        const first = Math.min(...known.map((c) => c.i));
        if (first < last) problems.push({ at, message: "a journey goes forward: this section was recorded before the one it follows. Move it, or make the episode topics" });
        last = Math.max(last, first);
      }
    });
    for (const s of e.sections) for (const id of s.clips) if (clips.get(id)?.copyOf) warnings.push(`${e.id} uses ${id}, a copy of ${clips.get(id)!.copyOf}.`);
    if (e.sections.length < 2 && e.kind !== "subject") warnings.push(`${e.id} has one section: a ${e.kind} film needs at least two, or it is a subject.`);
    if (minutes < 4) warnings.push(`${e.id} has only ${minutes.toFixed(1)} minutes of footage.`);
  });
  plan.unused.forEach((u, n) => u.clips.forEach((id) => put(id, `unused[${n}]`)));
  const missing = catalog.clips.filter((c) => !place.has(c.id)).map((c) => c.id);
  if (missing.length) problems.push({ at: "unused", message: `${missing.length} clips have no place: ${missing.join(", ")}. Put each in a section, or in unused with a reason` });
  return { problems, warnings };
}

/**
 * Does the cut keep to its episode's outline: each shot in the section its clip belongs to, the sections one after the
 * other, none told in two goes, and recording order where the section promises it?
 */
export function checkOutline(plan: Pick<CutPlan, "segments">, outline: Episode, manifest: Pick<Manifest, "clips">): SeriesProblem[] {
  const problems: SeriesProblem[] = [];
  const titles = outline.sections.map((s) => s.title);
  const order = new Map([...manifest.clips].sort((a, b) => (a.creationTime.value ?? "").localeCompare(b.creationTime.value ?? "") || a.id.localeCompare(b.id)).map((c, i) => [c.id, i]));
  let at = -1;
  let before: { clipId: string; start: number } | null = null;
  plan.segments.forEach((s, i) => {
    const where = `segments[${i}]`;
    if (s.hook) {
      if (at >= 0) problems.push({ at: where, message: "hook shots come first, before the first section" });
      return;
    }
    const k = titles.indexOf(s.section ?? "");
    if (k < 0) return void problems.push({ at: where, message: s.section ? `"${s.section}" is not a section of this episode's outline (${titles.join(" / ")})` : `say which section it is in: ${titles.join(" / ")}` });
    const home = outline.sections.findIndex((x) => x.clips.includes(s.clipId));
    if (home !== k) problems.push({ at: where, message: home < 0 ? `${s.clipId} is not in this episode's outline` : `${s.clipId} belongs to "${titles[home]}", not "${titles[k]}": a subject is told in one go` });
    if (k < at) problems.push({ at: where, message: `"${titles[k]}" comes back after "${titles[at]}": finish a section before the next` });
    if (k !== at) before = null;
    at = Math.max(at, k);
    const prev = before;
    if (outline.sections[k]!.order === "time" && prev && (order.get(s.clipId)! < order.get(prev.clipId)! || (s.clipId === prev.clipId && s.start < prev.start)))
      problems.push({ at: where, message: `"${titles[k]}" plays in recording order, and ${s.clipId} was recorded before ${prev.clipId}` });
    before = s;
  });
  for (const t of titles) if (!plan.segments.some((s) => s.section === t)) problems.push({ at: "segments", message: `nothing plays for "${t}": keep something from it, or take it out of the outline` });
  return problems;
}
