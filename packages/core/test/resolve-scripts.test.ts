import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error a Lua interpreter in JavaScript, for these tests only; it has no types
import fengari from "fengari";
import type { ColorPlan } from "../src/color/index.ts";
import { lutsLua, writeResolveScripts, type ResolveScripts } from "../src/export/resolve-scripts.ts";
import type { Timeline } from "../src/export/timeline.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { rat } from "../src/time/rational.ts";

/**
 * A stand-in for DaVinci Resolve 21.2.1 as probed on 2026-12-25: making a project drops what was not saved in the open
 * one, a name can be used once, SaveProject asks for a name (here: `cancel`) when there never was one, a missing file
 * raises an error, and there is no io. Every call worth checking goes into `log`.
 */
const FAKE = `
local log = {}
local function say(...) log[#log + 1] = table.concat({ ... }, " ") end
local function list(xs) return function() return xs end end
local function Item(path, lut)
  local it = { path = path, lut = lut or "" }
  function it:GetMediaPoolItem()
    if not path then return nil end
    return { GetClipProperty = function(_, k) return k == "File Path" and path or path:match("[^/]*$") end }
  end
  function it:GetLUT() return self.lut end
  function it:SetLUT(_, l) if S.notFound then return false end self.lut = l say("lut", (path:match("[^/]*$")), l) return true end
  return it
end
local function Timeline(items)
  local t = { marks = {} }
  function t:GetTrackCount() return 1 end
  function t:GetItemListInTrack() return items end
  function t:GetStartTimecode() return "00:00:00:00" end
  function t:SetCurrentTimecode() end
  function t:AddMarker(f, c, n, note) if self.marks[f] then return false end self.marks[f] = true say("mark", f, c, n, "/", note) return true end
  return t
end
local function Project(name, timeline)
  local p = {}
  function p:GetName() return name end
  function p:GetTimelineCount() return timeline and 1 or 0 end
  function p:GetCurrentTimeline() return timeline end
  function p:GetSetting() return S.managed and "davinciYRGBColorManagedv2" or "davinciYRGB" end
  function p:RefreshLUTList() return true end
  function p:GetMediaPool()
    return {
      GetRootFolder = function() return { GetClipList = list(S.media and { 1 } or {}), GetSubFolderList = list({}) } end,
      ImportTimelineFromFile = function(_, file) say("import", file) timeline = Timeline(S.items(Item)) return timeline end,
    }
  end
  return p
end
local open = Project("mine", S.open and Timeline(S.items(Item)) or nil)
local manager = {}
function manager:GetCurrentProject() return open end
function manager:SaveProject() if S.cancel then say("save cancelled") return false end say("save", open:GetName()) return true end
function manager:CreateProject(name) if S.taken and S.taken[name] then return nil end say("create", name) open = Project(name) return open end
resolve = { GetProjectManager = function() return manager end, OpenPage = function(_, p) say("page", p) end }
bmd = { fileexists = function() return not S.gone end }
io, require, dofile = nil, nil, nil
`;

function run(script: string, setup = ""): string[] {
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const code = `S = { items = function(Item) return { Item("/f/a.mov"), Item("/f/b.mov"), Item(nil) } end } ${setup}\n${FAKE}\n;(function()\n${script}\nend)()\nRESULT = table.concat(log, "\\n")`;
  if (lauxlib.luaL_dostring(L, to_luastring(code)) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  lua.lua_getglobal(L, to_luastring("RESULT"));
  const out = to_jsstring(lua.lua_tostring(L, -1)) as string;
  return out ? out.split("\n") : [];
}

describe("the scripts for DaVinci Resolve's menu", () => {
  let dir: string;
  let made: ResolveScripts;
  let importScript: string;
  let lutScript: string;
  const LUT = () => `SiftCut/${made.lutMenu!.replace("SiftCut LUT ", "")}/hlg_legal.cube`;
  const input = (color: string) => ({
    manifest: { footageDir: join(dir, "trip"), clips: [{ id: "a", file: "/f/a.mov" }, { id: "b", file: "/f/b.mov" }] } as unknown as Manifest,
    workDir: dir,
    color: { clips: [{ clipId: "a", relPath: "a.mov", profile: color, range: "legal" }, { clipId: "b", relPath: "b.mov", profile: "rec709", range: "legal" }], officialLuts: {} } as unknown as ColorPlan,
    balance: null,
    timeline: { fps: rat(25n), duration: 100n, pieces: [{ offset: 0n, markers: [{ at: 0n, title: "s1", note: "why \"this\"\nand that", review: false }] }, { offset: 50n, markers: [{ at: 0n, title: "s2", note: "", review: true }, { at: 0n, title: "B-roll", note: "海", color: "BLUE" }] }] } as unknown as Timeline,
    fcpxml: join(dir, "export", "timeline.fcpxml"),
  });
  const folders = () => ({ scripts: join(dir, "Scripts"), luts: join(dir, "LUT") });
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-resolve-"));
    await mkdir(folders().scripts);
    made = await writeResolveScripts(folders(), input("hlg"));
    importScript = await readFile(join(folders().scripts, `${made.importMenu}.lua`), "utf8");
    lutScript = await readFile(join(folders().scripts, `${made.lutMenu}.lua`), "utf8");
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("makes a project of the export: timeline, markers where the EDL has them, LUTs, saved", () => {
    const log = run(importScript);
    expect(log).toEqual([
      "create trip",
      `import ${join(dir, "export", "timeline.fcpxml")}`,
      'mark 0 Green s1 / why "this"',
      "and that",
      "mark 50 Red s2 / ",
      "mark 51 Blue B-roll / 海",
      `lut a.mov ${LUT()}`,
      "page edit",
      "save trip",
    ]);
  });

  it("saves the open project first, as Resolve would drop its unsaved changes, and does nothing when that is cancelled", () => {
    expect(run(importScript, "S.open = true").slice(0, 2)).toEqual(["save mine", "create trip"]);
    expect(run(importScript, "S.media = true").slice(0, 2)).toEqual(["save mine", "create trip"]);
    expect(run(importScript, "S.open = true S.cancel = true")).toEqual(["save cancelled"]);
  });

  it("never touches an earlier import: a name that is taken gets a number", () => {
    expect(run(importScript, 'S.taken = { ["trip"] = true, ["trip 2"] = true }')[0]).toBe("create trip 3");
  });

  it("says so when the export is gone, before anything is saved or made", () => {
    expect(run(importScript, "S.gone = true S.open = true")).toEqual([expect.stringMatching(/^mark 0 Red SiftCut: nothing imported \/ .*timeline\.fcpxml$/)]);
    expect(run(importScript, "S.gone = true")).toEqual([]);
  });

  it("puts the LUTs on an open timeline, keeps LUTs of the user's own, and finds relinked files by name", () => {
    expect(run(lutScript, "S.open = true")).toEqual([`lut a.mov ${LUT()}`, "page color"]);
    expect(run(lutScript, 'S.open = true S.items = function(Item) return { Item("/f/a.mov", "Mine/teal.cube"), Item("/nas/a.mov", "SiftCut/old/hlg.cube") } end')).toEqual([`lut a.mov ${LUT()}`, "page color"]);
    expect(run(lutScript)).toEqual([]);
  });

  it("explains why no LUT was put on, and leaves colour management alone", () => {
    const why = (setup: string, script = lutScript) => run(script, setup).filter((l) => /lut|no LUTs/.test(l));
    expect(why("S.open = true S.managed = true")).toEqual([expect.stringContaining("Colour management is on")]);
    expect(why("S.open = true S.notFound = true")).toEqual([expect.stringContaining("has not found SiftCut's")]);
    expect(why('S.open = true S.items = function(Item) return { Item("/f/b.mov") } end')).toEqual([expect.stringContaining("No clip here needs")]);
    // Importing a cut that needs none is nothing to explain; one that does is, on the first frame without a marker.
    expect(why('S.items = function(Item) return { Item("/f/b.mov") } end', importScript)).toEqual([]);
    expect(why("S.managed = true", importScript)).toEqual([expect.stringMatching(/^mark 1 Red SiftCut: no LUTs put on \/ Colour/)]);
  });

  it("knows a clip by its file name only when that name means one LUT", () => {
    const rows = lutsLua("SiftCut/x/", [
      { path: "/a/C0001.MP4", lut: "slog3.cube" },
      { path: "/b/C0001.MP4", lut: null },
      { path: '/a/say "hi".mov', lut: "hlg.cube" },
    ]).match(/^ {2}\[.*$/gm);
    expect(rows).toEqual(['  ["/a/C0001.MP4"] = "slog3.cube",', '  ["/a/say \\"hi\\".mov"] = "hlg.cube",', '  ["say \\"hi\\".mov"] = "hlg.cube",']);
  });

  it("gives each plan its own import script, and takes the LUT script away when no clip needs one any more", async () => {
    const plain = await writeResolveScripts(folders(), { ...input("rec709"), planPath: "/x/cut_plan-short.json" });
    expect(plain.lutMenu).toBeUndefined();
    expect((await readdir(folders().scripts)).sort()).toEqual([`${made.importMenu}.lua`, `${made.importMenu} cut_plan-short.lua`].sort());
    expect(run(await readFile(plain.files[0]!, "utf8"))[0]).toBe("create trip cut_plan-short");
    const none = await writeResolveScripts(folders(), { ...input("rec709"), fcpxml: undefined });
    expect(none.files).toEqual([]);
  });
});
