import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { CutPlanSchema, PACING_TABLE, readCutPlan, scanFolder } from "@siftcut/core";
import { reviewCommand } from "../src/review-cmd.ts";

// SC-25: what the second review before 0.1.9 found in the review page. The page's own script runs here, against
// stand-ins for the document and the video; in the first test its requests go to the real server's handler.
type Handle = (req: object, res: object) => Promise<void>;
const handles: Handle[] = [];
vi.mock("node:http", () => ({
  createServer(fn: Handle) {
    handles.push(fn);
    return { once() { return this; }, address: () => ({ port: 4600 }), listen(_p: number, _h: string, ready: () => void) { ready(); } };
  },
}));
const ask = async (handle: Handle, path: string, body?: object) => {
  let status = 0, data: any;
  await handle({ method: body ? "POST" : "GET", url: path, headers: { host: "127.0.0.1:4600", "content-type": "application/json" }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } }, { writeHead(n: number) { status = n; }, end(s: string) { data = JSON.parse(s); } });
  return { status, data };
};
/** Requests the page has sent that are not answered yet. */
let unanswered = 0;
/** Until every request of the page is answered, however slow the machine, and the page has dealt with the answers. */
const wait = async () => {
  do {
    while (unanswered) await new Promise((r) => setTimeout(r, 5));
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
  } while (unanswered);
};

/** The page, its script running: what it asked the server, and the handlers a browser would call. */
async function page(fetch: (url: string, opts?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>) {
  const html = await readFile(new URL("../src/review-page.html", import.meta.url), "utf8");
  const elements: Record<string, any> = {};
  const el = (id: string) => (elements[id] ??= { checked: id === "showDrop", classList: { toggle() {} }, on: {} as Record<string, (e: any) => void>, addEventListener(k: string, fn: (e: any) => void) { this.on[k] = fn; }, attrs: {} as Record<string, string>, setAttribute(n: string, v: string) { this.attrs[n] = v; }, getAttribute(n: string) { return this.attrs[n] ?? null; }, removeAttribute() {}, pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); }, paused: true, currentTime: 0, focus() {} });
  const sent: { url: string; body: any }[] = [];
  const hooks: Record<string, (e?: any) => void> = {};
  let frame = () => {};
  runInNewContext(html.split("<script>")[1]!.split("</script>")[0]!, {
    document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener(k: string, fn: (e: any) => void) { hooks[k] = fn; }, activeElement: null, body: null },
    window: { addEventListener(k: string, fn: () => void) { hooks[`window.${k}`] = fn; } },
    requestAnimationFrame(fn: () => void) { frame = fn; },
    fetch: async (url: string, opts?: any) => { if (opts?.body) sent.push({ url, body: JSON.parse(opts.body) }); unanswered++; try { return await fetch(url, opts); } finally { unanswered--; } },
  });
  await wait();
  const video = el("video");
  return { el, sent, video, frame: () => frame(), key: async (key: string) => { hooks.keydown!({ key, target: { matches: () => false }, preventDefault() {} }); await wait(); }, focus: async () => { hooks["window.focus"]!(); await wait(); }, selected: () => /data-key="([^"]+)" class="[^"]*\bsel\b/.exec(el("list").innerHTML)?.[1] };
}

let dir: string, manifest: string, file: string, id: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "siftcut-"));
  const src = join(dir, "trip"), workDir = join(dir, "work");
  await mkdir(src);
  await copyFile("fixtures/generated/footage/clip1_2398.mp4", join(src, "clip.mp4"));
  const scan = await scanFolder(src, { workDir });
  manifest = scan.manifestPath; file = join(workDir, "cut_plan.json"); id = scan.manifest.clips[0]!.id;
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
const shot = (start: number) => ({ clipId: id, sentenceIds: [], start, end: start + 1, reason: "Harbour", confidence: 1, takeRank: null, alternatives: [], review: false, muted: true });
const write = (starts: number[]) => writeFile(file, JSON.stringify(CutPlanSchema.parse({ schema: "siftcut.cut_plan", version: 1, createdAt: "2026-12-27T00:00:00Z", briefPresetId: "montage", params: { pacing: "standard", ...PACING_TABLE.standard, dropRetakes: false, keepFillers: true, order: "time", targetDurationSec: null, aspect: "16:9" }, kind: "montage", targetDurationSec: null, segments: starts.map(shot), dropped: [], pauses: [], keepPauses: [], totalDurationSec: starts.length })));

it("P1-A: an export refused because the cut changed stops what is playing before the list is replaced; D then acts on the line shown as selected", async () => {
  // Three shots of one clip, from 0, 1 and 2 s: the list calls them #*, #*~2, #*~3. Two review servers, A and B.
  await write([0, 1, 2]);
  handles.length = 0;
  await reviewCommand(manifest, { port: "4600", open: false });
  await reviewCommand(manifest, { port: "4600", open: false });
  const [a, b] = handles as [Handle, Handle];
  // (The server makes the clip's review copy when it starts; on a busy machine the list is there before the copy.
  // Without it the page has nothing to play, and says the cut is over.)
  await vi.waitFor(async () => expect((await ask(a, "/api/review")).data.media[id]).toBeTruthy(), { timeout: 60000, interval: 200 });
  const p = await page(async (url, opts) => { const r = await ask(a, url, opts?.body ? JSON.parse(opts.body) : undefined); return { ok: r.status < 400, status: r.status, json: async () => r.data }; });
  // A plays the cut from the first shot. The shot from 1 s is next in its queue, under the name "#*~2".
  await p.key(" ");
  expect(p.el("playing").textContent).toMatch(/Playing the cut/);
  // B leaves the shot from 1 s out. On disk "#*~2" is the shot from 2 s now.
  const seenByB = (await ask(b, "/api/review")).data;
  expect((await ask(b, "/api/edit", { op: "drop", key: `${id}#*~2`, rev: seenByB.rev })).status).toBe(200);
  // A, still playing, exports: refused (409), and the answer carries the cut as it is. No focus change, no reload.
  p.el("exp").onclick();
  // (The server reads the plan and the footage's files before it answers: waited for, however busy the machine.)
  await vi.waitFor(() => expect(p.el("toast").textContent).toMatch(/Nothing was done/), { timeout: 20000, interval: 50 });
  expect(p.sent.at(-1)!.url).toBe("/api/export");
  // It has stopped, and says why.
  expect(p.video.paused).toBe(true);
  expect(p.el("playing").textContent).toMatch(/Stopped: the cut has changed/);
  // The first shot's time runs out: nothing goes on to the shot that was left out, and the selection does not move.
  p.video.currentTime = 1.01; p.video.paused = false; p.frame(); await wait();
  expect(p.video.currentTime).toBe(1.01);
  expect(p.selected()).toBe(`${id}#*`);
  // D: the line the list shows as selected, the first shot. The shot from 2 s stays in the cut.
  await p.key("d");
  expect(p.sent.at(-1)).toEqual({ url: "/api/edit", body: { op: "drop", key: `${id}#*`, rev: expect.any(String) } });
  // (The save is waited for: on a busy machine it takes longer than the page's answer to the key.)
  await vi.waitFor(async () => expect((await readCutPlan(file)).segments.map((s) => s.start)).toEqual([2]), { timeout: 20000, interval: 100 });
});

const line = (key: string, start: number, state = "keep", more: object = {}) => ({ state, key, clipId: "b", sentenceIds: [], parts: [{ start, end: start + 2 }], shots: [], takes: [], phrases: [], pauses: [], start, end: start + 2, cutAt: 0, text: key, file: "b.mp4", reason: "test", ...more });
const served = (items: object[], rev = "r1") => ({ rev, model: { items, totalSec: 8 }, problems: [], name: "trip", media: { b: "/media/b" }, canUndo: false });

it("P1-A: every answer that carries another cut stops what is playing first: a refused edit, an undo, a reload", async () => {
  for (const how of ["edit", "undo", "focus"] as const) {
    let now = served([line("b#*", 1), line("b#*~2", 4), line("b#*~3", 7)]);
    const other = served([line("b#*", 1), line("b#*~3", 4, "drop"), line("b#*~2", 7)], "r2");
    const p = await page(async (url) => (url === "/api/edit" ? { ok: false, status: 409, json: async () => ({ ...other, error: "Nothing was done." }) } : { ok: true, status: 200, json: async () => (url === "/api/undo" ? other : now) }));
    await p.key(" ");
    expect(p.el("playing").textContent, how).toMatch(/Playing the cut/);
    now = other;
    if (how === "edit") await p.key("d");
    else if (how === "undo") { p.el("undo").onclick(); await wait(); }
    else await p.focus();
    expect(p.el("playing").textContent, how).toMatch(/Stopped: the cut has changed/);
    expect(p.video.paused, how).toBe(true);
    p.video.currentTime = 3.01; p.video.paused = false; p.frame(); await wait();
    expect(p.video.currentTime, how).toBe(3.01);
    expect(p.selected(), how).toBe("b#*");
  }
});

it("P3-A: a contact sheet's time outside the piece that is in the cut plays from there", async () => {
  // The piece is 1–3 s of a 10 s clip; its sheet has pictures at 0 and 8 s.
  const p = await page(async () => ({ ok: true, status: 200, json: async () => served([line("b#*", 1, "keep", { sheet: { url: "/sheet/b", times: [0, 8], columns: 2, rows: 1 } })]) }));
  const press = async (t: number) => { p.el("list").on.click!({ target: { closest: (q: string) => (q.startsWith("li") ? { dataset: { key: "b#*" } } : q.includes("button") ? { dataset: { sheetTime: String(t) }, disabled: false } : null) }, clientX: 0, clientY: 0 }); const go = p.video.on.loadedmetadata; delete p.video.on.loadedmetadata; go?.({}); await wait(); };
  await press(8);
  expect(p.video.currentTime).toBe(8);
  // The next frame: still playing, not "Paused." (it had the piece's end, 3 s, as where to stop).
  p.frame(); await wait();
  expect(p.video.paused).toBe(false);
  expect(p.el("playing").textContent).not.toMatch(/Paused/);
  // The clip plays to its end, and then it is over.
  p.video.on.ended?.({}); await wait();
  expect(p.el("playing").textContent).toMatch(/Paused|End/);
  // A time before the piece plays up to the piece's end, as before.
  await press(0);
  p.video.currentTime = 2.9; p.frame(); await wait();
  expect(p.video.paused).toBe(false);
  p.video.currentTime = 3.01; p.frame(); await wait();
  expect(p.video.paused).toBe(true);
});

it("P3-B: the time strip keeps one stop in the tab order when the selected line is left out", async () => {
  const stops = (html: string) => (html.match(/tabindex="0"/g) ?? []).length;
  let now = served([line("a#*", 1), line("b#*", 4), line("c#*", 7)]);
  const p = await page(async () => ({ ok: true, status: 200, json: async () => now }));
  expect(stops(p.el("strip").innerHTML)).toBe(1);
  // D on the first line, left-out lines shown: the selection stays on it, and it is not on the strip any more.
  now = served([line("a#*", 1, "drop"), line("b#*", 4), line("c#*", 7)], "r2");
  await p.key("d");
  expect(p.selected()).toBe("a#*");
  expect((p.el("strip").innerHTML.match(/<button/g) ?? []).length).toBe(2);
  expect(stops(p.el("strip").innerHTML)).toBe(1);
  // Nothing in the cut: no button, no stop.
  now = served([line("b#*", 1, "drop")], "r3");
  await p.focus();
  expect(stops(p.el("strip").innerHTML)).toBe(0);
});

// SC-27: the review's `bacda`. Four clips; the first a plays 1–3 s, the last a 4–6 s. Another page leaves the first a
// out, so on disk "a#*" is the shot from 4 s. This page plays the cut from b and asks for an export, which is refused.
// (`id` is the line's place on the table: it stays the line's own while the keys are counted again.)
const shotOf = (key: string, clipId: string, start: number, id: string, state = "keep") => ({ ...line(key, start, state), clipId, file: `${clipId}.mp4`, id });
const bacda = { ...served([shotOf("b#*", "b", 1, "p1"), shotOf("a#*", "a", 1, "p2"), shotOf("c#*", "c", 1, "p3"), shotOf("d#*", "d", 1, "p4"), shotOf("a#*~2", "a", 4, "p5")]), media: { a: "/media/a", b: "/media/b", c: "/media/c", d: "/media/d" } };
const bcda = { ...bacda, rev: "r2", model: { items: [shotOf("b#*", "b", 1, "p1"), shotOf("a#*~2", "a", 1, "p2", "drop"), shotOf("c#*", "c", 1, "p3"), shotOf("d#*", "d", 1, "p4"), shotOf("a#*", "a", 4, "p5")], totalSec: 8 } };
const refused = async (url: string) => (url === "/api/export" ? { ok: false, status: 409, json: async () => ({ ...bcda, error: "Nothing was done." }) } : { ok: true, status: 200, json: async () => bacda });
/** The video's metadata arrives: the listener next() left, called once, as a browser does. */
const loaded = async (p: Awaited<ReturnType<typeof page>>) => { const go = p.video.on.loadedmetadata; delete p.video.on.loadedmetadata; go?.({}); await wait(); };

it("P1-A: the refusal arrives while the next clip is still loading: its metadata, arriving after, starts nothing", async () => {
  const p = await page(refused);
  await p.key(" ");
  await loaded(p);
  // b runs out: the page goes on to a from 1 s, another file, and waits for it to load.
  p.video.currentTime = 3.01; p.frame(); await wait();
  expect(p.video.attrs.src).toBe("/media/a");
  expect(p.selected()).toBe("a#*");
  // The export is refused, and the list is the cut as it is: stopped.
  p.el("exp").onclick(); await wait();
  expect(p.video.paused).toBe(true);
  expect(p.el("playing").textContent).toMatch(/Stopped: the cut has changed/);
  // The selection is still the same shot, a from 1 s, which is left out now and has another name: not the shot from
  // 4 s that has taken its name.
  expect(p.selected()).toBe("a#*~2");
  // Now a has loaded. It was to play from 1 s, a shot that is left out: nothing moves, nothing plays.
  p.video.currentTime = 0;
  await loaded(p);
  expect(p.video.paused).toBe(true);
  expect(p.video.currentTime).toBe(0);
  expect(p.el("playing").textContent).toMatch(/Stopped: the cut has changed/);
  // And a frame later still.
  p.frame(); await wait();
  expect(p.video.paused).toBe(true);
  // D is for that line: it asks to bring the shot from 1 s back. The shot from 4 s is not touched.
  await p.key("d");
  expect(p.sent.at(-1)!.body).toEqual({ op: "keep", key: "a#*~2", rev: "r2" });
});

it("P1-A: the next clip has loaded and plays when the refusal arrives: it stops, and stays stopped", async () => {
  const p = await page(refused);
  await p.key(" ");
  await loaded(p);
  p.video.currentTime = 3.01; p.frame(); await wait();
  await loaded(p);
  expect(p.video.paused).toBe(false);
  expect(p.video.currentTime).toBe(1);
  p.el("exp").onclick(); await wait();
  expect(p.video.paused).toBe(true);
  expect(p.el("playing").textContent).toMatch(/Stopped: the cut has changed/);
  p.video.currentTime = 3.01; p.frame(); await wait();
  expect(p.video.paused).toBe(true);
  expect(p.video.attrs.src).toBe("/media/a");
  // D is for the line the list shows as selected: the shot that was playing, a from 1 s, under its new name.
  expect(p.selected()).toBe("a#*~2");
  await p.key("d");
  expect(p.sent.at(-1)!.body).toEqual({ op: "keep", key: "a#*~2", rev: "r2" });
});

it("a clip that was still loading when something else was asked to play does not jump back to what it was loading for", async () => {
  const p = await page(refused);
  // The second line (a from 1 s) is asked to play: another file, loading.
  await p.key("ArrowDown");
  p.el("line").onclick(); await wait();
  expect(p.video.attrs.src).toBe("/media/a");
  // Before it has loaded, the last line (a from 4 s, the same file) is asked for instead.
  for (let i = 0; i < 3; i++) await p.key("ArrowDown");
  expect(p.selected()).toBe("a#*~2");
  p.el("line").onclick(); await wait();
  expect(p.video.currentTime).toBe(4);
  // The file's metadata arrives: for the first request, which is over.
  await loaded(p);
  expect(p.video.currentTime).toBe(4);
  expect(p.selected()).toBe("a#*~2");
});

// SC-29: a line's `id` is its place on the table of places, and a file without a table (a new plan, one the AI
// director saved whole, one from 0.1.8) is given p1, p2, p3 … in the cut's order each time it is read. So the same id
// may be another shot after the file was replaced. The selection stays with a line only if it is the same picture.
const four = (order: string, rev: string, more: Record<string, object> = {}) => ({ ...served([...order].map((c, n) => ({ ...shotOf(`${c}#*`, c, 1, `p${n + 1}`), ...more[c] })), rev), media: { a: "/media/a", b: "/media/b", c: "/media/c", d: "/media/d" } });
/** A page showing `first`, with c selected; then the file is `then`, and the page learns it by a refused D or by coming back into focus. */
async function replaced(first: object, then: object, how: "refused" | "focus", select = 2) {
  let now = first;
  const p = await page(async (url) => (url === "/api/edit" && now !== first && !p.sent.some((x) => x.body.rev === (then as any).rev) ? { ok: false, status: 409, json: async () => ({ ...then, error: "Nothing was done." }) } : { ok: true, status: 200, json: async () => now }));
  for (let i = 0; i < select; i++) await p.key("ArrowDown");
  now = then;
  if (how === "refused") await p.key("d"); else await p.focus();
  return p;
}

it("P1: the cut replaced whole (bacd, then dbac): the selection is still c, and D is for c", async () => {
  for (const how of ["refused", "focus"] as const) {
    const p = await replaced(four("bacd", "r1"), four("dbac", "r2"), how);
    expect(p.selected(), how).toBe("c#*");
    const before = p.sent.length;
    await p.key("d");
    expect(p.sent.slice(before).map((x) => x.body), how).toEqual([{ op: "drop", key: "c#*", rev: "r2" }]);
  }
});

it("shots of one clip put in another order elsewhere: the selection goes with the footage, under the key it has now", async () => {
  // a from 1 s ("a#*", p1), a from 4 s ("a#*~2", p2), b. Elsewhere the two a change places: the names follow the order.
  // (SC-29 selected no line here. SC-32: the footage from 1 s is one line in the old list and one in the new, so it is
  // known which line was meant. Not the line that has its old key, which is the shot from 4 s.)
  const first = { ...served([shotOf("a#*", "a", 1, "p1"), shotOf("a#*~2", "a", 4, "p2"), shotOf("b#*", "b", 1, "p3")], "r1"), media: { a: "/media/a", b: "/media/b" } };
  const then = { ...served([shotOf("a#*", "a", 4, "p1"), shotOf("a#*~2", "a", 1, "p2"), shotOf("b#*", "b", 1, "p3")], "r2"), media: { a: "/media/a", b: "/media/b" } };
  for (const how of ["refused", "focus"] as const) {
    const p = await replaced(first, then, how, 0);
    expect(p.selected(), how).toBe("a#*~2");
    const before = p.sent.length;
    await p.key("d");
    expect(p.sent.slice(before).map((x) => x.body), how).toEqual([{ op: "drop", key: "a#*~2", rev: "r2" }]);
  }
});

it("P1: a new plan over the old one (siftcut plan --force): other pictures under the same ids and keys select nothing", async () => {
  const p = await replaced(four("bacd", "r1"), four("bacd", "r2", { c: { start: 6, end: 8, parts: [{ start: 6, end: 8 }] } }), "focus");
  expect(p.selected()).toBeUndefined();
  expect(p.el("toast").textContent).toMatch(/No line is selected: choose one/);
  const before = p.sent.length;
  await p.key("d");
  expect(p.sent.slice(before)).toEqual([]);
});

it("P1: a spoken line keeps the selection by its sentences, wherever the cut now has it", async () => {
  const said = (key: string, id: string) => ({ ...shotOf(key, "talk", 1, id), sentenceIds: [key.split("#")[1]] });
  const first = { ...served([said("talk#s1", "p1"), said("talk#s2", "p2"), shotOf("b#*", "b", 1, "p3")], "r1"), media: { talk: "/media/talk", b: "/media/b" } };
  const then = { ...served([shotOf("b#*", "b", 1, "p1"), said("talk#s1", "p2"), said("talk#s2", "p3")], "r2"), media: { talk: "/media/talk", b: "/media/b" } };
  const p = await replaced(first, then, "focus", 0);
  expect(p.selected()).toBe("talk#s1");
});

it("P2: left-out lines hidden, and the selected line is left out elsewhere: no line is selected, D does nothing", async () => {
  let now: object = four("bacd", "r1");
  const then = four("bacd", "r2", { a: { state: "drop" } });
  const p = await page(async (url) => (url === "/api/export" ? { ok: false, status: 409, json: async () => ({ ...then, error: "Nothing was done." }) } : { ok: true, status: 200, json: async () => now }));
  p.el("showDrop").checked = false;
  await p.key("ArrowDown");
  expect(p.selected()).toBe("a#*");
  now = then;
  p.el("exp").onclick(); await wait();
  expect(p.selected()).toBeUndefined();
  const before = p.sent.length;
  await p.key("d");
  expect(p.sent.slice(before)).toEqual([]);
  // The arrows select again, from the top.
  await p.key("ArrowDown");
  expect(p.selected()).toBeDefined();
});

it("this page's own change still moves on from a line it hides, and stays at the place when a take is swapped", async () => {
  let now: object = four("bacd", "r1");
  const p = await page(async () => ({ ok: true, status: 200, json: async () => now }));
  p.el("showDrop").checked = false;
  await p.key("ArrowDown");
  now = four("bacd", "r2", { a: { state: "drop" } });
  await p.key("d");
  expect(p.selected()).toBe("c#*");
});

// SC-32: the rule for the selection, whole. Rather no line than the wrong one.
const nothingOn = async (p: Awaited<ReturnType<typeof page>>, what: string) => {
  expect(p.selected(), what).toBeUndefined();
  const before = p.sent.length;
  await p.key("d");
  expect(p.sent.slice(before), what).toEqual([]);
};

/** A change of this page's own (the "Checked" button of a line): the answer is the cut after it. */
const ownChange = async (p: Awaited<ReturnType<typeof page>>, key: string) => { p.el("list").on.click!({ target: { closest: (q: string) => (q.startsWith("li") ? { dataset: { key } } : q === "button" ? { dataset: { ok: "" }, disabled: false } : null) } }); await wait(); };

it("1: no line selected stays no line selected, however often the window comes back", async () => {
  // c is selected; elsewhere the cut becomes b, a, d. No line; then the window is left and come back to, twice.
  const p = await replaced(four("bacd", "r1"), four("bad", "r2"), "refused");
  await nothingOn(p, "after the refusal");
  await p.focus();
  await nothingOn(p, "back in the window");
  await p.focus();
  await nothingOn(p, "and again");
});

it("2: the same footage on two lines: after a change elsewhere, which of them was meant cannot be told, so none is", async () => {
  // a, b, a, d, every shot 1–3 s; the first a is selected. Elsewhere it is taken away: b, a, d.
  const twice = { ...served([shotOf("a#*", "a", 1, "p1"), shotOf("b#*", "b", 1, "p2"), shotOf("a#*~2", "a", 1, "p3"), shotOf("d#*", "d", 1, "p4")], "r1"), media: { a: "/media/a", b: "/media/b", d: "/media/d" } };
  const once = { ...served([shotOf("b#*", "b", 1, "p1"), shotOf("a#*", "a", 1, "p2"), shotOf("d#*", "d", 1, "p3")], "r2"), media: { a: "/media/a", b: "/media/b", d: "/media/d" } };
  for (const how of ["refused", "focus"] as const) await nothingOn(await replaced(twice, once, how, 0), how);
  // The other way round: one a, and elsewhere it is there twice.
  await nothingOn(await replaced(once, { ...twice, rev: "r3" }, "focus", 1), "one becomes two");
});

it("2: a spoken sentence on two lines (a piece of it as footage, then the whole): its sentences alone do not make them one line", async () => {
  const said = (key: string, id: string, start: number, end: number) => ({ ...shotOf(key, "talk", start, id), sentenceIds: ["s3"], end, parts: [{ start, end }] });
  const first = { ...served([said("talk#s3", "p1", 3.6, 5.3), shotOf("b#*", "b", 1, "p2"), said("talk#s3~2", "p3", 3, 6)], "r1"), media: { talk: "/media/talk", b: "/media/b" } };
  const then = { ...served([shotOf("b#*", "b", 1, "p1"), said("talk#s3", "p2", 3, 6)], "r2"), media: { talk: "/media/talk", b: "/media/b" } };
  for (const how of ["refused", "focus"] as const) await nothingOn(await replaced(first, then, how, 0), how);
});

it("3: this page's own change keeps the selection on the line by its id, whatever the line shows after it", async () => {
  // b, then a long spoken piece (s1 and s2 as one line, p2), selected. The page cuts the last words of s1 out: the
  // list has s1 as a line that is left out, and p2 is s2 alone, under another key.
  const piece = (key: string, sentenceIds: string[], id: string | undefined, state = "keep") => ({ ...shotOf(key, "talk", 1, id as string), sentenceIds, state });
  let now: object = { ...served([shotOf("b#*", "b", 1, "p1"), piece("talk#s1", ["s1", "s2"], "p2"), shotOf("d#*", "d", 1, "p3")], "r1"), media: { talk: "/media/talk", b: "/media/b", d: "/media/d" } };
  const p = await page(async () => ({ ok: true, status: 200, json: async () => now }));
  await p.key("ArrowDown");
  expect(p.selected()).toBe("talk#s1");
  const { id: _, ...leftOut } = piece("talk#s1", ["s1"], undefined, "drop");
  now = { ...(now as any), rev: "r2", model: { items: [shotOf("b#*", "b", 1, "p1"), leftOut, piece("talk#s2", ["s2"], "p2"), shotOf("d#*", "d", 1, "p3")], totalSec: 8 } };
  await ownChange(p, "talk#s1");
  expect(p.sent.at(-1)!.url).toBe("/api/edit");
  expect(p.selected()).toBe("talk#s2");
  await p.key("d");
  expect(p.sent.at(-1)!.body).toEqual({ op: "drop", key: "talk#s2", rev: "r2" });
});

it("own changes: a line whose id is gone keeps the place only on the same clip; D after D with left-out lines hidden walks down the list", async () => {
  // A take swapped in from another clip has no line of the old id: no line is selected by the list (the page then
  // selects the take itself, as before).
  let now: object = four("bacd", "r1");
  const p = await page(async () => ({ ok: true, status: 200, json: async () => now }));
  await p.key("ArrowDown");
  now = { ...four("bxcd", "r2"), model: { items: [shotOf("b#*", "b", 1, "p1"), shotOf("x#*", "x", 1, "p9"), shotOf("c#*", "c", 1, "p3"), shotOf("d#*", "d", 1, "p4")], totalSec: 8 } };
  await ownChange(p, "a#*");
  expect(p.selected()).toBeUndefined();
  // Hidden left-out lines: D, D, D takes out a, c, d in turn.
  let cut = four("bacd", "r1");
  const q = await page(async () => ({ ok: true, status: 200, json: async () => cut }));
  q.el("showDrop").checked = false;
  await q.key("ArrowDown");
  const gone: string[] = [];
  for (const [n, c] of [..."acd"].entries()) {
    expect(q.selected()).toBe(`${c}#*`);
    gone.push(c);
    cut = four("bacd", `r${n + 2}`, Object.fromEntries(gone.map((g) => [g, { state: "drop" }])));
    await q.key("d");
    expect(q.sent.at(-1)!.body).toMatchObject({ op: "drop", key: `${c}#*` });
  }
});


it("SC-33: a sentence that is in the cut twice, its second line moved up beside the first: the two become one line, and no other line is selected", async () => {
  // The cut says s1 s4 s1 s3, the second s1 selected. Moved up, it joins the first s1: the line of its id is gone, and
  // the line now at its place is s3, of the same clip (a talk is one clip). s3 was in the list before the move under
  // its own id, so it is not what the selected line became: no line is selected, and D asks nothing.
  const said = (key: string, sentenceIds: string[], id: string) => ({ ...shotOf(key, "talk", 1, id), sentenceIds });
  const cut = (items: object[], rev: string) => ({ ...served(items, rev), media: { talk: "/media/talk" } });
  let now: object = cut([said("talk#s1", ["s1"], "p1"), said("talk#s4", ["s4"], "p2"), said("talk#s1~2", ["s1"], "p3"), said("talk#s3", ["s3"], "p4")], "r1");
  const p = await page(async () => ({ ok: true, status: 200, json: async () => now }));
  await p.key("ArrowDown");
  await p.key("ArrowDown");
  expect(p.selected()).toBe("talk#s1~2");
  now = cut([said("talk#s1", ["s1", "s1"], "p1"), said("talk#s4", ["s4"], "p2"), said("talk#s3", ["s3"], "p4")], "r2");
  p.el("list").on.click!({ target: { closest: (q: string) => (q.startsWith("li") ? { dataset: { key: "talk#s1~2" } } : q === "button" ? { dataset: { move: "-1" }, disabled: false } : null) } });
  await wait();
  expect(p.sent.at(-1)).toEqual({ url: "/api/edit", body: { op: "move", key: "talk#s1~2", after: "talk#s1", rev: "r1" } });
  await nothingOn(p, "after the move");
});
