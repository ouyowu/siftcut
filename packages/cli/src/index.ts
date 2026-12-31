#!/usr/bin/env -S npx tsx
import { Command } from "commander";
import { existingFolder, scannedManifest } from "./folder.ts";
import { VERSION, checkSiftcutHome, checkTools, defaultModelsDir, resolveManifestPath, resolveToolPaths, siftcutHome } from "@siftcut/core";
import { scanCommand } from "./scan-cmd.ts";
import { checkCommand, compareCommand, exportCommand, organizeCommand } from "./export-cmd.ts";
import { reviewCommand, reviewPort } from "./review-cmd.ts";
import { goCommand } from "./go-cmd.ts";
import { catalogCommand, seriesCommand } from "./series-cmd.ts";
import { serveMcp } from "./mcp.ts";
import { planCommand } from "./plan-cmd.ts";
import { takesCommand } from "./takes-cmd.ts";
import { findCommand, tagCommand } from "./tag-cmd.ts";
import { musicCommand } from "./music-cmd.ts";
import { lessonsCommand } from "./lessons-cmd.ts";
import { montageCommand } from "./montage-cmd.ts";
import { transcribeCommand } from "./transcribe-cmd.ts";
import { briefCommand, presetsCommand } from "./presets-cmd.ts";
import { collect, colorApplyCommand, colorBalanceCommand, colorCompareCommand, colorDetectCommand, colorLooksCommand, colorLutCommand, colorProfilesCommand } from "./color-cmd.ts";

const program = new Command();

/** Commands that read a scan and have no wording of their own for a folder that is missing or not scanned. */
const WORKS_ON_A_SCAN = new Set(["transcribe", "tag", "music", "takes", "brief", "organize", "compare", "color detect", "color balance", "color apply"]);
program.hook("preAction", (_, command) => {
  const opts = command.opts();
  for (const name of ["threads", "limit", "concurrency"]) {
    const value = opts[name];
    if (value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1))
      throw new Error(`--${name} must be a positive integer.`);
  }
  if (opts.length !== undefined && (!Number.isFinite(Number(opts.length)) || Number(opts.length) <= 0))
    throw new Error("--length must be a positive number of seconds.");
  if (opts.port !== undefined) reviewPort(opts.port);
  // After the options, so a mistyped option is reported first: is the folder there, and scanned? One wording for all (folder.ts).
  const name = command.parent?.name() === "color" ? `color ${command.name()}` : command.name();
  if (name === "catalog") existingFolder(command.args[0]!);
  if (WORKS_ON_A_SCAN.has(name)) scannedManifest(command.args[0]!);
});

/** A command that answers with an exit code (the preflight's: 2 = a draft with open gaps) sets it; 0 leaves it alone. */
const exits =
  <A extends unknown[]>(command: (...args: A) => Promise<number | void>) =>
  async (...args: A) => {
    const code = await command(...args);
    if (code) process.exitCode = code;
  };

program
  .name("siftcut")
  .description("Local-first AI rough-cut assistant: footage folder -> cut_plan.json -> an editable timeline for DaVinci Resolve, Final Cut Pro and Premiere")
  .version(VERSION)
  .option("--mcp", "run as an MCP server, so an AI client such as Claude Code can direct the cut (see docs/mcp.md)");

program
  .command("doctor")
  .description("check that ffmpeg, ffprobe and whisper.cpp are available")
  .option("--lang <code>", "en | zh", "en")
  .action(async (opts: { lang?: string }) => {
    const zh = opts.lang === "zh";
    const lacking = zh ? "缺少   " : "MISSING";
    const statuses = await checkTools(resolveToolPaths());
    for (const s of statuses) {
      const mark = s.ok ? "ok     " : lacking;
      console.log(`${mark} ${s.name.padEnd(8)} ${s.ok ? s.version : `${s.path}: ${s.error}`}`);
    }
    const home = siftcutHome();
    if (zh) {
      console.log(`\n数据    模型：${defaultModelsDir()}`);
      console.log(`        分析：${home ? `${home}/projects/<文件夹名>-<编号>` : "<素材文件夹>/.siftcut   （设置 SIFTCUT_HOME 可以把两者都放到系统盘以外）"}`);
    } else {
      console.log(`\ndata    models: ${defaultModelsDir()}`);
      console.log(`        analysis: ${home ? `${home}/projects/<folder>-<id>` : "<footage folder>/.siftcut"}${home ? "" : "   (set SIFTCUT_HOME to keep both off the system disk)"}`);
    }
    let missing = false;
    try {
      checkSiftcutHome();
    } catch (e) {
      missing = true;
      console.log(`\n${lacking} ${(e as Error).message}`);
    }
    const required = statuses.filter((s) => s.name !== "whisper");
    if (missing || required.some((s) => !s.ok)) process.exitCode = 1;
  });

program
  .command("catalog")
  .description("look at a whole trip before cutting: every clip in recording order on contact sheets, with its first words (fast; nothing is scanned)")
  .argument("<dir>", "footage folder; folders inside it count too")
  .option("-l, --language <code>", "spoken language (en, zh, ...): also writes down the first 30 seconds said in each clip")
  .option("--lang <code>", "language of the messages: en | zh", "en")
  .action(catalogCommand);

program
  .command("series")
  .description("sort the catalogued footage into episodes and sections from a plan file: one folder of links per episode, with its outline")
  .argument("<dir>", "the catalogued footage folder")
  .argument("<plan>", "JSON with episodes and unused clips (docs/series.md)")
  .option("--check", "only report problems")
  .option("--lang <code>", "language of the messages: en | zh", "en")
  .action(seriesCommand);

program
  .command("go")
  .argument("<dir>", "footage folder")
  .option("--model <name>", "whisper.cpp model name or path to a ggml .bin (default: base.en for English, large-v3-turbo-q5_0 for other languages)")
  .option("-l, --language <code>", "spoken language: en, zh (Mandarin), ...", "en")
  .option("--port <n>", "port of the review page on this computer", "4600")
  .option("--no-open", "do not open the browser")
  .option("--music <songs...>", "make a montage cut to these songs instead (scan, tag, music, montage, colour, export)")
  .option("--length <seconds>", "with --music: how long (default: all the songs, one after another)")
  .option("--aspect <ratio>", "with --music: 16:9 | 9:16 | 1:1")
  .option("--like <film>", "with --music: a finished film whose shot lengths the montage takes")
  .option("--pace <pace>", "with --music: relaxed | standard | tight")
  .option("--look <id>", "a colour look on every clip, after the conversion to normal colour (`siftcut color looks` lists them)")
  .option("--preset <id>", "the edit preset for the brief, when it is not asked (not in a terminal); a preset with required fields needs `siftcut brief <folder> --preset <id> --set <field>=<value> --yes` first")
  .option("--lang <code>", "language of the questions and messages: en | zh", "en")
  .description("the whole first pass in one command: scan, brief (asked once), transcribe, rough cut, then the review page; with --music, a montage")
  .action(exits(goCommand));

program
  .command("scan")
  .argument("<dir>", "footage folder")
  .option("--lang <code>", "en | zh", "en")
  .option("--fix-vfr", "transcode variable-frame-rate clips to constant-frame-rate proxies")
  .option("-r, --recursive", "include subfolders")
  .option("--work-dir <dir>", "where manifest.json, audio/ and proxies/ go (default: $SIFTCUT_HOME/projects/<folder>-<id>, else <dir>/.siftcut)")
  .option("--no-cache", "re-analyze every clip even if unchanged")
  .option("-j, --concurrency <n>", "clips analyzed in parallel")
  .description("probe clips, prefilter misfires/black/silence, write manifest.json")
  .action(scanCommand);

program
  .command("transcribe")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--model <name>", "whisper.cpp model name (downloaded on first use) or path to a ggml .bin (default: base.en for English, large-v3-turbo-q5_0 for other languages)")
  .option("-l, --language <code>", "spoken language: en, zh (Mandarin), ja, auto, ...", "en")
  .option("-t, --threads <n>", "whisper threads")
  .option("--models-dir <dir>", "where models are cached (default: $SIFTCUT_HOME/models, else ~/.cache/siftcut/models)")
  .option("--vocab <words>", 'names, brands and jargon in the footage, e.g. "DaVinci Resolve, Osmo Pocket 3, Mia"')
  .option("--force", "re-transcribe even if a fresh transcript exists")
  .description("word-level transcription, cut points snapped to silence, NG retake detection")
  .option("--lang <code>", "language of the messages: en | zh", "en")
  .action(transcribeCommand);

program
  .command("tag")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--lang <code>", "en | zh", "en")
  .description("what each shot shows (local AI, nothing uploaded) and stretches that look unusable (misfires, out of focus), into content.json")
  .action(tagCommand);

program
  .command("music")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .argument("<songs...>", "the song(s) to cut to, in playing order (any format ffmpeg reads); a long video needs several; not copied")
  .option("--lang <code>", "en | zh", "en")
  .description("tempo, beats and loudness of the songs a montage is cut to, into music.json")
  .action(musicCommand);

program
  .command("montage")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--length <seconds>", "how long (default: all the songs, one after another)")
  .option("--aspect <ratio>", "16:9 | 9:16 | 1:1 (default: the brief's, else 16:9)")
  .option("--like <film>", "a finished film whose shot lengths this cut takes, on this song's beats (default: the brief's --like)")
  .option("--pace <pace>", "shot lengths: relaxed | standard | tight")
  .option("--force", "replace an existing cut_plan.json (it is backed up)")
  .option("--lang <code>", "en | zh", "en")
  .description("cut the best shots to the song's beats (after `tag` and `music`), into cut_plan.json")
  .action(exits(montageCommand));

program
  .command("find")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .argument("<description>", 'what the shot shows, in English ("dancers in costume", "sunset over the sea") or a tag name such as 美食')
  .option("--lang <code>", "en | zh", "en")
  .option("--limit <n>", "how many shots", "10")
  .description("find shots by what they show, from `siftcut tag`'s image vectors (local, nothing uploaded)")
  .action(findCommand);

program
  .command("takes")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .description("rank repeated takes of the same line (completeness, fluency, audio, picture), write takes.json")
  .option("--lang <code>", "language of the messages: en | zh", "en")
  .action(takesCommand);

program
  .command("presets")
  .argument("[id]", "show one preset: its fields and director prompt")
  .option("--lang <code>", "en | zh", "en")
  .description("list the edit presets (explainer, review, vlog, event recap, ...)")
  .action(presetsCommand);

program
  .command("brief")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("-p, --preset <id>", "preset id (default: ask, with suggestions from the footage)")
  .option("--set <key=value>", "answer a field without being asked; repeatable", (v: string, acc: string[]) => [...acc, v], [] as string[])
  .option("--lang <code>", "en | zh", "en")
  .option("--print", "also print the full director prompt")
  .option("-y, --yes", "do not ask; use --set answers and defaults")
  .option("--like <film>", "a video you already edited: its pauses and shot lengths set the pacing, so the rough cut keeps your rhythm")
  .description("pick an edit preset, fill in what it needs, write edit_brief.json")
  .action(briefCommand);

const colorCmd = program.command("color").description("one-click color: restore log footage to normal colour, add a look, write LUTs for Resolve");
colorCmd.command("profiles").option("--lang <code>", "en | zh", "en").description("cameras and log formats SiftCut can convert").action(colorProfilesCommand);
colorCmd.command("looks").option("--lang <code>", "en | zh", "en").description("creative looks (cinematic, warm film, ...)").action(colorLooksCommand);
colorCmd
  .command("detect")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--look <id>", "look to apply after the conversion (see `color looks`)")
  .option("--camera <name=profile>", "profile for every clip from a camera; remembered in color.json; repeatable", collect, [] as string[])
  .option("--clip <clip=profile>", "profile for one clip (id or relative path); repeatable", collect, [] as string[])
  .option("--official-lut <profile=path>", "manufacturer .cube for a profile without a published formula; repeatable", collect, [] as string[])
  .option("--lang <code>", "en | zh", "en")
  .description("work out which log format each clip was shot in, write color.json")
  .action(colorDetectCommand);
colorCmd
  .command("balance")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--lang <code>", "en | zh", "en")
  .description("bring the shots' exposure and colour close to each other before the look (after `color detect`, best after the cut)")
  .action(colorBalanceCommand);
colorCmd
  .command("apply")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--no-preview", "skip the before|after stills")
  .option("--size <n>", "LUT grid size (default 65)")
  .option("--lang <code>", "en | zh", "en")
  .description("write one LUT per camera profile into color/luts and before|after previews")
  .action(colorApplyCommand);
colorCmd
  .command("lut")
  .requiredOption("--profile <id>", "input profile (see `color profiles`)")
  .option("--look <id>", "look", "none")
  .option("--range <r>", "legal | full: how the camera stores levels", "legal")
  .option("--size <n>", "grid size", "65")
  .option("--official-lut <path>", "manufacturer LUT, for profiles without a formula")
  .requiredOption("-o, --out <file>", "output .cube")
  .description("write a single LUT without a footage folder")
  .action(colorLutCommand);
colorCmd.command("compare").argument("<a>", ".cube").argument("<b>", ".cube").description("how far apart two LUTs are (check SiftCut's against the manufacturer's)").action(colorCompareCommand);

program
  .command("plan")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--sort <mode>", "clip order: time | filename (default: from the brief; time falls back to filename when creation_time is unreliable)")
  .option("--keep-pause <clip@seconds[=keep]>", "keep the pause at this time in the clip, in full or this many seconds of it; saved in cut_plan.json; repeatable", collect, [] as string[])
  .option("--force", "replace an existing cut_plan.json (backed up first; marked pauses are kept)")
  .option("--check", "only check the existing cut_plan.json, e.g. after editing it by hand")
  .option("--plan <file>", "with --check: check this plan instead of cut_plan.json")
  .description("generate cut_plan.json with rules, without AI: the fallback for the AI director (--mcp); needs edit_brief.json")
  .option("--lang <code>", "language of the messages: en | zh", "en")
  .action(exits(planCommand));

program
  .command("export")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder; uses the cut_plan.json next to the manifest", (v: string) => resolveManifestPath(v))
  .option("--plan <file>", "export this plan instead of cut_plan.json, to export/<its name>/")
  .option("--fps <rate>", "timeline frame rate, e.g. 29.97 or 30000/1001 (default: the rate of most of the cut)")
  .option("--format <fmt>", "fcpxml | otio | xml (Premiere) | all", "all")
  .option("--no-preview", "skip preview.mp4")
  .option("--taiwan", "subtitles and titles in Traditional Chinese with Taiwan's words (繁體，台灣用詞)")
  .option("--verify-stills", "after the preview: check that it decodes, and write verify-stills.jpg, a sheet of stills from its key places")
  .option("--lang <code>", "en | zh", "en")
  .description("compile cut_plan.json into timelines for DaVinci Resolve and Final Cut Pro (FCPXML 1.10, or 1.11 with HDR clips), Premiere (FCP 7 XML) and OTIO, and a low-bitrate preview; exit code 0 = every piece bound, 2 = a draft with open gaps (preflight.json), 1 = cannot be exported")
  .action(exits(exportCommand));

program
  .command("check")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--plan <file>", "check this plan instead of cut_plan.json")
  .description("preflight a cut plan without exporting it (preflight.json; exit code 0 / 2 / 1 as export), and check an exported preview.mp4: decoding, frames, loudness, verify-stills.jpg")
  .option("--lang <code>", "language of the messages: en | zh", "en")
  .action(exits(checkCommand));

program
  .command("organize")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--lang <code>", "keywords in en | zh", "en")
  .description("every clip in one Final Cut Pro event (organize.fcpxml): keywords for what each scene shows, shot size, speech and day; unusable stretches rejected, what the cut uses as favourites")
  .action(organizeCommand);

program
  .command("compare")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .argument("<finished>", "the finished timeline as FCPXML, exported from Final Cut Pro or DaVinci Resolve")
  .option("--plan <file>", "the rough cut it was made from, if not cut_plan.json")
  .description("how much of the rough cut stayed in the film you made of it, what you took out and what you put in its place")
  .option("--lang <code>", "language of the messages: en | zh", "en")
  .action(compareCommand);

program
  .command("lessons")
  .option("--retire <ids...>", "stop using these lessons (L1 L2 ...)")
  .option("--lang <code>", "en | zh", "en")
  .description("the rules you agreed to after earlier films, which the AI director follows, and whether the shots they chose stayed")
  .action(lessonsCommand);

program
  .command("review")
  .argument("<manifest>", "manifest.json, its work folder, or the footage folder", (v: string) => resolveManifestPath(v))
  .option("--lang <code>", "en | zh", "en")
  .option("--port <n>", "port on this computer", "4600")
  .option("--no-open", "do not open the browser")
  .description("go through cut_plan.json line by line in your browser: keep, leave out, swap takes, then export")
  .action(reviewCommand);

try {
  // Not a command, so an unknown command still gets its usual error.
  if (process.argv[2] === "--mcp") await serveMcp();
  else await program.parseAsync();
} catch (e) {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
