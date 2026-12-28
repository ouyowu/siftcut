import { existsSync } from "node:fs";
import { mkdir, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import type { Balance, ColorPlan } from "../color/index.ts";
import type { Manifest } from "../manifest/schema.ts";
import { projectName } from "../paths.ts";
import { mediaPath } from "./index.ts";
import { placedMarkers } from "./markers-edl.ts";
import { lutWriter } from "./preview.ts";
import type { Timeline } from "./timeline.ts";

/**
 * What DaVinci Resolve does not take from a timeline file (LUTs, and in FCPXML the markers) a script in its Scripts menu
 * can put on, in the free version too (21.2.1). Such a script reads no files and finds only LUTs in Resolve's own LUT
 * folder. So an export writes into Resolve's folders: the LUTs of the preview (conversion, balance and the look chosen, if any), and two
 * scripts that carry their data themselves: one makes a project of the export, one puts the LUTs on an open timeline.
 */
export interface ResolveFolders {
  scripts: string;
  luts: string;
}

/** Resolve's folders on this Mac; null when it is not installed, elsewhere, or with SIFTCUT_RESOLVE=off. */
export function resolveFolders(env: NodeJS.ProcessEnv = process.env, home = homedir()): ResolveFolders | null {
  if (process.platform !== "darwin" || env.SIFTCUT_RESOLVE === "off") return null;
  const own = "Library/Application Support/Blackmagic Design/DaVinci Resolve";
  const folders = { scripts: join(home, own, "Fusion", "Scripts", "Utility"), luts: join("/", own, "LUT") };
  return Object.values(folders).every((f) => existsSync(f)) ? folders : null;
}

export interface ResolveScripts {
  /** Names in Workspace → Scripts: the script that makes a project of this export (not without a timeline.fcpxml) … */
  importMenu?: string;
  /** … and the one that puts the LUTs on, when a clip of the footage folder needs one. */
  lutMenu?: string;
  /** Clips of the footage folder that get a LUT, used in this cut or not. */
  lutClipIds: string[];
  files: string[];
}

export interface ResolveScriptsInput {
  manifest: Manifest;
  workDir: string;
  color: ColorPlan;
  balance: Balance | null;
  timeline: Timeline;
  /** The timeline.fcpxml just written, if one was. */
  fcpxml?: string;
  /** The plan, when it is not cut_plan.json: each has its own import script, as it has its own export folder. */
  planPath?: string;
}

export async function writeResolveScripts(folders: ResolveFolders, o: ResolveScriptsInput): Promise<ResolveScripts> {
  const name = projectName(o.manifest.footageDir);
  const lutDir = join(folders.luts, "SiftCut", name);
  await mkdir(lutDir, { recursive: true });
  // What cannot be converted is told with the preview.
  const lutFor = lutWriter({ color: o.color, balance: o.balance, workDir: o.workDir, tmpDir: lutDir, size: 65 }, []);
  const clips: { clipId: string; path: string; lut: string | null }[] = [];
  for (const c of o.manifest.clips) clips.push({ clipId: c.id, path: mediaPath(c, o.workDir), lut: await lutFor(c.id) });
  const out: ResolveScripts = { lutClipIds: clips.filter((c) => c.lut).map((c) => c.clipId), files: [] };
  const put = lutsLua(`SiftCut/${name}/`, clips);
  const write = async (menu: string, lua: string) => {
    const file = join(folders.scripts, `${menu}.lua`);
    await writeFile(file, lua);
    out.files.push(file);
    return menu;
  };

  const lutMenu = `SiftCut LUT ${name}`;
  if (out.lutClipIds.length) out.lutMenu = await write(lutMenu, `${HEAD}${put}${LUT_ONLY}`);
  else {
    await rm(join(folders.scripts, `${lutMenu}.lua`), { force: true });
    await rmdir(lutDir).catch(() => {}); // kept when an earlier export's LUTs are in it: a project may use them
  }
  if (o.fcpxml) {
    const plan = o.planPath ? ` ${basename(o.planPath, extname(o.planPath))}` : "";
    out.importMenu = await write(`SiftCut import ${name}${plan}`, `${HEAD}${put}${importLua(resolve(o.fcpxml), `${basename(o.manifest.footageDir)}${plan}`, o.timeline)}`);
  }
  return out;
}

/** A Lua string. JSON's are Lua's too, but for control characters other than line breaks and tabs, which no name here has. */
const lua = (s: string) => JSON.stringify(s);

const HEAD = `-- Written by \`siftcut export\`; the next export writes it again.

-- A script here has no window to answer in: a red marker at the start of the timeline says what went wrong.
local function tell(timeline, what, why)
  timeline:SetCurrentTimecode(timeline:GetStartTimecode())
  for frame = 0, 24 do
    if timeline:AddMarker(frame, "Red", "SiftCut: " .. what, why, 1, "") then return end
  end
end

`;

/**
 * Lua: the table of LUTs and putLuts(). A clip is known by its path, or, once relinked to files elsewhere, by a file name
 * that means one LUT here.
 */
export function lutsLua(folder: string, clips: readonly { path: string; lut: string | null }[]): string {
  const byName = new Map<string, Set<string | null>>();
  for (const c of clips) byName.set(basename(c.path), (byName.get(basename(c.path)) ?? new Set()).add(c.lut));
  const known = new Map<string, string>();
  for (const { path, lut } of clips) {
    if (!lut) continue;
    known.set(path, lut);
    if (byName.get(basename(path))!.size === 1) known.set(basename(path), lut);
  }
  return `-- The LUTs that turn log and HDR clips into normal colour, with the balance and the look, as in preview.mp4. They are in Resolve's LUT folder.
local folder = ${lua(folder)}
local luts = {
${[...known].map(([key, lut]) => `  [${lua(key)}] = ${lua(lut)},\n`).join("")}}

-- Puts them on node 1 of the clips that need one; a LUT of your own there is kept. Returns how many clips need one, and
-- why none was put on.
local function putLuts(project, timeline)
  local needed, done = 0, 0
  local managed = project:GetSetting("colorScienceMode") ~= "davinciYRGB"
  project:RefreshLUTList()
  for track = 1, timeline:GetTrackCount("video") do
    for _, item in ipairs(timeline:GetItemListInTrack("video", track)) do
      local media = item:GetMediaPoolItem()
      local lut = media and (luts[media:GetClipProperty("File Path")] or luts[media:GetClipProperty("File Name")])
      if lut then
        needed = needed + 1
        local now = item:GetLUT(1)
        if not managed and (now == "" or now:find("SiftCut", 1, true)) and item:SetLUT(1, folder .. lut) then done = done + 1 end
      end
    end
  end
  if done > 0 then return needed end
  if needed == 0 then return needed, "No clip here needs one of these LUTs." end
  if managed then return needed, "Colour management is on and converts these clips itself. To use the LUTs, set Color science to DaVinci YRGB (Project Settings)." end
  return needed, "The clips have LUTs of your own on node 1, or Resolve has not found SiftCut's (restart it)."
end

`;
}

const LUT_ONLY = `local project = resolve:GetProjectManager():GetCurrentProject()
local timeline = project and project:GetCurrentTimeline()
if not timeline then return end
local _, why = putLuts(project, timeline)
if why then tell(timeline, "no LUTs put on", why) else resolve:OpenPage("color") end
`;

/** Lua: a new project named after the footage folder, with the timeline, its markers (as the marker EDL has them) and LUTs. */
function importLua(fcpxml: string, name: string, t: Timeline): string {
  const markers = placedMarkers(t).map((m) => `  { ${m.frame}, ${lua(m.color)}, ${lua(m.title)}, ${lua(m.note)} },\n`);
  return `local file = ${lua(fcpxml)}
local name = ${lua(name)}
local markers = {
${markers.join("")}}

local manager = resolve:GetProjectManager()
local open = manager:GetCurrentProject()
if bmd.fileexists and not bmd.fileexists(file) then
  local timeline = open and open:GetCurrentTimeline()
  if timeline then tell(timeline, "nothing imported", "The export is gone, or its disk is not connected: " .. file) end
  return
end

-- Making a project closes the open one, and Resolve drops what was not saved in it without asking. An empty one has nothing
-- to save. For one that never had a name Resolve asks for it; cancelling that leaves everything as it was.
if open then
  local root = open:GetMediaPool():GetRootFolder()
  local empty = open:GetTimelineCount() == 0 and #root:GetClipList() == 0 and #root:GetSubFolderList() == 0
  if not empty and not manager:SaveProject() then return end
end

local project = manager:CreateProject(name)
for n = 2, 99 do
  if project then break end
  project = manager:CreateProject(name .. " " .. n) -- the name is taken: an earlier import is never touched
end
if not project then return end
local timeline = project:GetMediaPool():ImportTimelineFromFile(file, {})
if not timeline then return end
for _, m in ipairs(markers) do timeline:AddMarker(m[1], m[2], m[3], m[4], 1, "") end
local needed, why = putLuts(project, timeline)
resolve:OpenPage("edit")
if needed > 0 and why then tell(timeline, "no LUTs put on", why) end
manager:SaveProject()
`;
}
