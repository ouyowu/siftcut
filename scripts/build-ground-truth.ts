/**
 * Drafts ground_truth.json from a finished film's Concat edit project and the notes of the pipeline that cut it,
 * and lists the segments that pipeline picked automatically, for a human to review.
 *
 *   npx tsx scripts/build-ground-truth.ts --project <concat.json> --analysis <dir> --footage <dir> --out <dir>
 *
 * --analysis holds plan.json, built.json, cards.json, asr.json and clips.json. Writes to --out (normally the
 * footage's work folder):
 *   ground_truth.json         only if it does not exist yet, so hand edits are never overwritten
 *   ground_truth_review.md    always, from the ground_truth.json on disk
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export interface Sources {
  project: {
    media: Array<{ id: string; path: string }>;
    clips: Array<{ id: string; kind: string; mediaId: string; start: number; duration: number; sourceStart: number; speed: number }>;
  };
  plan: Array<{ name: string; in: number; out: number; why: string }>;
  built: Array<{ clip: string; name: string; in: number; tl_start: number; len: number }>;
  cards: Array<{ start: number; big: string; note: string }>;
  asr: Record<string, Array<{ start: number; end: number; text: string }>>;
  clips: Array<{ name: string; dur: number }>;
}

export interface UsedSegment {
  start: number;
  end: number;
  filmStart: number;
  filmEnd: number;
  why: string | null;
}

export interface GroundTruth {
  schema: "siftcut.ground_truth";
  version: 0;
  status: string;
  footageDir: string;
  derivedFrom: { project: string; notes: string[] };
  clips: Array<{
    file: string;
    durationSec: number;
    usable: boolean | null;
    reviewed: boolean;
    used: UsedSegment[];
    sentences: Array<{ start: number; end: number; text: string; label: "keep" | "drop"; inFilm: number; bestTake: string | null }>;
    note: string;
  }>;
  keyMoments: Array<{ label: string; detail: string; filmStart: number; file: string | null; time: number | null }>;
}

/** How the old pipeline's plan.json marks a window it chose by sharpness alone. */
const AUTO_PICK = "选最清楚的一段";

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function buildGroundTruth(s: Sources, paths: { project: string; footageDir: string }): GroundTruth {
  const fileOf = new Map(s.project.media.map((m) => [m.id, basename(m.path)]));
  const video = s.project.clips.filter((c) => c.kind === "video").sort((a, b) => a.start - b.start);

  // The reasons in plan.json only apply if the project still is what that plan built.
  const changed = video.filter((v) => {
    const b = s.built.find((x) => x.clip === v.id);
    return !b || b.name !== fileOf.get(v.mediaId) || Math.abs(b.in - v.sourceStart) > 0.01 || Math.abs(b.len - v.duration) > 0.01 || Math.abs(b.tl_start - v.start) > 0.01;
  });
  if (changed.length || video.length !== s.built.length)
    throw new Error(`The edit project differs from built.json (${changed.map((c) => c.id).join(", ") || "segment count"}); plan.json's reasons may not apply.`);

  const clips = s.clips.map((clip) => {
    const used = video
      .filter((v) => fileOf.get(v.mediaId) === clip.name)
      .map((v) => ({
        start: round3(v.sourceStart),
        end: round3(v.sourceStart + v.duration * v.speed),
        filmStart: round3(v.start),
        filmEnd: round3(v.start + v.duration),
        why: s.plan.find((p) => p.name === clip.name && Math.abs(p.in - v.sourceStart) < 0.01)?.why ?? null,
      }));
    const sentences = (s.asr[clip.name] ?? []).map(({ start, end, text }) => {
      const overlap = used.reduce((t, u) => t + Math.max(0, Math.min(end, u.end) - Math.max(start, u.start)), 0);
      const inFilm = round3(overlap / Math.max(1e-6, end - start));
      return { start, end, text, label: inFilm >= 0.5 ? ("keep" as const) : ("drop" as const), inFilm, bestTake: null };
    });
    return { file: clip.name, durationSec: round3(clip.dur), usable: used.length ? true : null, reviewed: false, used, sentences, note: "" };
  });

  const keyMoments = s.cards.map((card) => {
    const t = card.start + 0.5; // past any transition at the cut
    const v = video.find((x) => t >= x.start && t < x.start + x.duration);
    return {
      label: card.big,
      detail: card.note,
      filmStart: card.start,
      file: v ? (fileOf.get(v.mediaId) ?? null) : null,
      time: v ? round3(v.sourceStart + (t - v.start) * v.speed) : null,
    };
  });

  return {
    schema: "siftcut.ground_truth",
    version: 0,
    status: "draft",
    footageDir: paths.footageDir,
    derivedFrom: {
      project: paths.project,
      notes: [
        "used[] = source ranges on the film's video track. They record what the old automated pipeline chose, not a human judgement: review every segment in ground_truth_review.md.",
        "usable = true only means the clip appears in the film. Set it to false for clips you would drop.",
        "sentences[] come from the old pipeline's speech recognition, which can invent lines. label = keep when at least half of the sentence is in the film. Fill in bestTake for repeated lines.",
        "keyMoments[] = the film's chapter cards, mapped to the clip on screen 0.5 s after each card appears.",
      ],
    },
    clips,
    keyMoments,
  };
}

/** m:ss.s, as shown by video players. */
export function clock(sec: number): string {
  const tenths = Math.round(sec * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

/** Checklist of the automatically picked segments, in film order. */
export function reviewList(gt: Pick<GroundTruth, "clips">): { count: number; markdown: string } {
  const rows = gt.clips
    .flatMap((c) => c.used.filter((u) => u.why?.includes(AUTO_PICK)).map((u) => ({ file: c.file, ...u })))
    .sort((a, b) => a.filmStart - b.filmStart);
  const lines = rows.map(
    (r, i) => `| ${i + 1} | ${r.file} | ${clock(r.start)}–${clock(r.end)} | ${clock(r.filmStart)}–${clock(r.filmEnd)} | ${(r.end - r.start).toFixed(1)} | ${r.why} |`,
  );
  return {
    count: rows.length,
    markdown: [
      `# 旧工具自动挑选的片段（${rows.length} 段，按成片顺序）`,
      "",
      "时间格式是 分:秒。判断请直接写进 `ground_truth.json`，不要写在这里：重新运行脚本会覆盖这份清单。",
      "",
      "| 编号 | 素材 | 素材里的时间 | 成片里的时间 | 秒 | 旧工具的理由 |",
      "|---|---|---|---|---|---|",
      ...lines,
      "",
    ].join("\n"),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values } = parseArgs({ options: { project: { type: "string" }, analysis: { type: "string" }, footage: { type: "string" }, out: { type: "string" } } });
  const need = (name: keyof typeof values) => {
    const v = values[name];
    if (!v) throw new Error(`missing --${name}`);
    return resolve(v);
  };
  const [project, analysis, footageDir, out] = [need("project"), need("analysis"), need("footage"), need("out")];
  const read = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;
  const part = <K extends keyof Sources>(name: K) => read<Sources[K]>(join(analysis, `${name}.json`));

  const gtPath = join(out, "ground_truth.json");
  if (existsSync(gtPath)) console.log(`kept      ${gtPath}`);
  else {
    const sources: Sources = { project: read(project), plan: part("plan"), built: part("built"), cards: part("cards"), asr: part("asr"), clips: part("clips") };
    writeFileSync(gtPath, `${JSON.stringify(buildGroundTruth(sources, { project, footageDir }), null, 2)}\n`);
    console.log(`written   ${gtPath}`);
  }
  const review = reviewList(read<GroundTruth>(gtPath));
  const reviewPath = join(out, "ground_truth_review.md");
  writeFileSync(reviewPath, review.markdown);
  console.log(`written   ${reviewPath} (${review.count} segments)`);
}
