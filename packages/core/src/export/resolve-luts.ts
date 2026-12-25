import { existsSync } from "node:fs";
import { mkdir, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Balance, ColorPlan } from "../color/index.ts";
import type { Manifest } from "../manifest/schema.ts";
import { projectName } from "../paths.ts";
import { mediaPath } from "./index.ts";
import { lutWriter } from "./preview.ts";

/**
 * DaVinci Resolve takes no LUT from a timeline file. A script in its Scripts menu can put them on, in the free version
 * too (21.2.1), but it reads no files and finds only LUTs in Resolve's own LUT folder. So an export writes both there:
 * the LUTs of the preview (conversion and balance, no look), and a script that knows which clip gets which.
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

export interface ResolveLuts {
  /** The script's name in Workspace → Scripts. */
  menu: string;
  script: string;
  /** Clips of the footage folder that get a LUT, used in this cut or not. */
  clipIds: string[];
}

/** Writes the LUTs and the script for a footage folder; null (and an earlier script removed) when no clip needs one. */
export async function writeResolveLuts(folders: ResolveFolders, o: { manifest: Manifest; workDir: string; color: ColorPlan; balance: Balance | null }): Promise<ResolveLuts | null> {
  const name = projectName(o.manifest.footageDir);
  const menu = `SiftCut LUT ${name}`;
  const script = join(folders.scripts, `${menu}.lua`);
  const lutDir = join(folders.luts, "SiftCut", name);
  await mkdir(lutDir, { recursive: true });
  // What cannot be converted is told with the preview.
  const lutFor = lutWriter({ color: o.color, balance: o.balance, workDir: o.workDir, tmpDir: lutDir, size: 65 }, []);
  const clips: { clipId: string; path: string; lut: string | null }[] = [];
  for (const c of o.manifest.clips) clips.push({ clipId: c.id, path: mediaPath(c, o.workDir), lut: await lutFor(c.id) });
  const clipIds = clips.filter((c) => c.lut).map((c) => c.clipId);
  if (!clipIds.length) {
    await rm(script, { force: true });
    await rmdir(lutDir).catch(() => {}); // kept when an earlier export's LUTs are in it: a project may use them
    return null;
  }
  await writeFile(script, lutScript(`SiftCut/${name}/`, clips));
  return { menu, script, clipIds };
}

/** Lua. A clip is known by its path, or, once relinked to files elsewhere, by a file name that means one LUT here. */
export function lutScript(folder: string, clips: readonly { path: string; lut: string | null }[]): string {
  const byName = new Map<string, Set<string | null>>();
  for (const c of clips) byName.set(basename(c.path), (byName.get(basename(c.path)) ?? new Set()).add(c.lut));
  const known = new Map<string, string>();
  for (const { path, lut } of clips) {
    if (!lut) continue;
    known.set(path, lut);
    if (byName.get(basename(path))!.size === 1) known.set(basename(path), lut);
  }
  // JSON's strings are Lua's, but for control characters, which no camera writes into a file name.
  return `-- Written by \`siftcut export\`; the next export writes it again.
-- Puts the LUTs that turn log and HDR clips into normal colour (as in preview.mp4) on node 1 of the clips of the
-- timeline that is open. A node with a LUT of your own is left alone. The LUTs are in Resolve's LUT folder, under SiftCut.
local folder = ${JSON.stringify(folder)}
local luts = {
${[...known].map(([key, lut]) => `  [${JSON.stringify(key)}] = ${JSON.stringify(lut)},`).join("\n")}
}

local project = resolve:GetProjectManager():GetCurrentProject()
local timeline = project and project:GetCurrentTimeline()
if not timeline then return end

-- A script here has no window to answer in: a red marker at the start says why nothing was done.
local function tell(why)
  timeline:SetCurrentTimecode(timeline:GetStartTimecode())
  for frame = 0, 24 do
    if timeline:AddMarker(frame, "Red", "SiftCut: no LUTs put on", why, 1, "") then return end
  end
end

if project:GetSetting("colorScienceMode") ~= "davinciYRGB" then
  return tell("Colour management is on and converts these clips itself. To use the LUTs, set Color science to DaVinci YRGB (Project Settings).")
end

project:RefreshLUTList()
local done = 0
for track = 1, timeline:GetTrackCount("video") do
  for _, item in ipairs(timeline:GetItemListInTrack("video", track)) do
    local media = item:GetMediaPoolItem()
    local lut = media and (luts[media:GetClipProperty("File Path")] or luts[media:GetClipProperty("File Name")])
    if lut then
      local now = item:GetLUT(1)
      if now == "" or now:find("SiftCut", 1, true) then
        if item:SetLUT(1, folder .. lut) then done = done + 1 end
      end
    end
  end
end
if done == 0 then return tell("No clip here needs these LUTs, each has a LUT of your own on node 1, or Resolve has not found the LUTs (restart it).") end
resolve:OpenPage("color")
`;
}
