import { beforeAll, expect, it, vi } from "vitest";
import { reviewCommand } from "../src/review-cmd.ts";

// Exercise the request handler without binding a port or reading any real media.
let handle: (req: object, res: object) => Promise<void>;
vi.mock("node:http", () => ({
  createServer(fn: typeof handle) {
    handle = fn;
    let port = 0, failed: (e: object) => void;
    return {
      address: () => ({ port }),
      once(_event: string, fn: typeof failed) { failed = fn; return this; },
      // Port 1 is taken, port 2 may not be opened: what a real listen reports for them.
      listen(_port: number, _host: string, ready: () => void) {
        if (_port === 1 || _port === 2) return failed({ code: _port === 1 ? "EADDRINUSE" : "EACCES", message: `listen ${_port === 1 ? "EADDRINUSE" : "EACCES"}` });
        port = _port || 9876; ready();
      },
    };
  },
}));
const disk = vi.hoisted(() => ({ n: 0 }));
vi.mock("@siftcut/core", () => ({
  makeReviewCopies: async () => ({ files: new Map(), warnings: [] }),
  readManifest: async () => ({ footageDir: "trip" }),
  loadReview: async () => ({ plan: { n: disk.n }, problems: [], context: {}, workDir: "." }),
  editPlan: async (plan: typeof disk) => ({ n: plan.n + 1 }),
  saveReviewedPlan: async (_: string, next: typeof disk, old: typeof disk) => {
    if (old.n !== disk.n) throw new Error("changed");
    disk.n = next.n;
  },
  reviewModel: () => ({}),
  resolveFolders: () => null,
  exportCutPlan: async () => ({
    files: ["/w/export/preflight.json", "/w/export/timeline.fcpxml"], warnings: [{ code: "x", message: "w" }],
    preflight: { status: "draft", exitCode: 2, plan: "cut_plan.json", checked: {}, invalid: [], gaps: [{ code: "short_of_target", at: "totalDurationSec", message: "9.6 s of the 600 s asked for." }] },
  }),
  clipShots: async () => [],
}));

beforeAll(() => reviewCommand("manifest.json", { port: "4600", open: false }));

async function status(method: string, headers: Record<string, string>, route = "/api/undo") {
  let code = 0;
  await handle({
    method, url: method === "GET" ? "/api/review" : route,
    headers: { host: "127.0.0.1:4600", "content-type": "application/json", ...headers },
    async *[Symbol.asyncIterator]() { yield Buffer.from("{}"); },
  }, { writeHead(n: number) { code = n; }, end() {} });
  return code;
}

it("allows the review page to read and edit", async () => {
  expect(await status("GET", {})).toBe(200);
  expect(await status("POST", { origin: "http://127.0.0.1:4600" })).toBe(200);
});
it("checks the host on reads", async () => {
  expect(await status("GET", { host: "other.invalid:4600" })).toBe(403);
});
it("checks the origin and exact JSON media type before edits", async () => {
  expect(await status("POST", { origin: "http://localhost:8000" })).toBe(403);
  expect(await status("POST", { "content-type": "application/jsonp" })).toBe(403);
});

it.each([["0", "localhost:9876"], ["80", "127.0.0.1"]])("uses the bound port for %s", async (port, host) => {
  await reviewCommand("manifest.json", { port, open: false });
  expect(await status("GET", { host, origin: "http://" + host })).toBe(200);
  expect(await status("GET", { host: "localhost:4600" })).toBe(403);
});
it("on port 80 takes the address it prints, with or without the :80", async () => {
  await reviewCommand("manifest.json", { port: "80", open: false });
  for (const host of ["127.0.0.1:80", "localhost:80", "127.0.0.1", "localhost"]) {
    expect(await status("GET", { host }), host).toBe(200);
    expect(await status("POST", { host, origin: "http://" + host }), host).toBe(200);
  }
  // A browser leaves the default port out of Origin even when the address bar had it.
  expect(await status("POST", { host: "127.0.0.1:80", origin: "http://127.0.0.1" })).toBe(200);
  expect(await status("POST", { host: "127.0.0.1:80", origin: "http://localhost" })).toBe(403);
  expect(await status("GET", { host: "127.0.0.1:8080" })).toBe(403);
});
it.each(["-1", "65536", "abc", "0.5"])("rejects port %s before preparing copies", async (port) => {
  await expect(reviewCommand("manifest.json", { port, open: false })).rejects.toThrow(/--port/);
});
it("serializes quick edits with reloads and preserves both undo steps", async () => {
  await reviewCommand("manifest.json", { port: "4600", open: false });
  const codes = await Promise.all([status("POST", {}, "/api/edit"), status("POST", {}, "/api/edit"), status("GET", {})]);
  expect(codes).toEqual([200, 200, 200]);
  expect(disk.n).toBe(2);
  await status("POST", {});
  expect(disk.n).toBe(1);
  await status("POST", {});
  expect(disk.n).toBe(0);
});

it("says how to try again when the port cannot be used, in the language asked for", async () => {
  await expect(reviewCommand("manifest.json", { port: "1", open: false })).rejects.toThrow(/Use a free port: siftcut review "manifest.json" --port 0$/);
  await expect(reviewCommand("manifest.json", { port: "1", open: false, lang: "zh" })).rejects.toThrow(/请换用空闲端口重试：siftcut review "manifest.json" --port 0 --lang zh$/);
  // A port below 1024 needs an administrator: say so, and offer one that does not.
  await expect(reviewCommand("manifest.json", { port: "2", open: false })).rejects.toThrow(/below 1024.*--port 0$/s);
  await expect(reviewCommand("manifest.json", { port: "2", open: false, lang: "zh" })).rejects.toThrow(/1024 以下.*--port 0 --lang zh$/s);
});

it("tells a refused request which address to open", async () => {
  await reviewCommand("manifest.json", { port: "4600", open: false });
  let body = "";
  await handle({ method: "GET", url: "/api/review", headers: { host: "other.invalid:4600" }, async *[Symbol.asyncIterator]() {} }, { writeHead() {}, end(s: string) { body = s; } });
  expect(JSON.parse(body).error).toMatch(/http:\/\/127\.0\.0\.1:4600\//);
});

it("tells the page whether the export passed its preflight, as the command line does with its exit code", async () => {
  await reviewCommand("manifest.json", { port: "4600", open: false });
  let body = "";
  await handle({ method: "POST", url: "/api/export", headers: { host: "127.0.0.1:4600", "content-type": "application/json" }, async *[Symbol.asyncIterator]() { yield Buffer.from("{}"); } },
    { writeHead() {}, end(s: string) { body = s; } });
  expect(JSON.parse(body)).toEqual({
    files: ["/w/export/preflight.json", "/w/export/timeline.fcpxml"], warnings: ["w"],
    preflight: { status: "draft", exitCode: 2, file: "/w/export/preflight.json", gaps: ["totalDurationSec: 9.6 s of the 600 s asked for."] },
  });
});

it("has the page say a draft is a draft, what is open and where it is listed", async () => {
  const page = await (await import("node:fs/promises")).readFile(new URL("../src/review-page.html", import.meta.url), "utf8");
  const said = /function exported\(out\) \{[\s\S]*?\n\}/.exec(page)?.[0];
  expect(said, "the page has no exported(out)").toBeTruthy();
  const exported = new Function(`${said}; return exported;`)() as (out: object) => string;
  const files = ["/w/export/preflight.json", "/w/export/timeline.fcpxml"];
  expect.soft(exported({ files, warnings: [], preflight: { status: "pass", exitCode: 0, file: files[0], gaps: [] } })).toMatch(/Wrote 2 files.*Preflight: pass\./);
  const draft = exported({ files, warnings: ["w"], preflight: { status: "draft", exitCode: 2, file: files[0], gaps: ["totalDurationSec: 9.6 s of the 600 s asked for.", "segments[2]: x"] } });
  expect.soft(draft).toMatch(/draft.*2 gaps.*9\.6 s of the 600 s asked for.*\/w\/export\/preflight\.json.*decisions\.md/s);
  expect(draft).toMatch(/1 warning[^s]/);
});

// The page's small decisions are plain functions in its script: taken out of the HTML and run here.
const pageFunctions = async (...names: string[]) => {
  const page = await (await import("node:fs/promises")).readFile(new URL("../src/review-page.html", import.meta.url), "utf8");
  const bodies = names.map((n) => {
    const body = new RegExp(`function ${n}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`).exec(page)?.[0];
    expect(body, `the page has no ${n}()`).toBeTruthy();
    return body;
  });
  return new Function(`${bodies.join("\n")}; return { ${names.join(", ")} };`)() as Record<string, (...a: any[]) => any>;
};
const page = () => import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/review-page.html", import.meta.url), "utf8"));

it("moves the selection only over lines the filters show", async () => {
  const { shownKeys, stepKey } = await pageFunctions("shownKeys", "stepKey");
  const all = [{ key: "a", state: "keep" }, { key: "b", state: "drop" }, { key: "c", state: "review" }, { key: "d", state: "drop" }, { key: "e", state: "keep" }];
  const keys = all.map((l) => l.key);
  expect(shownKeys(all, true, false)).toEqual(keys);
  const noDrops = shownKeys(all, false, false);
  expect(noDrops).toEqual(["a", "c", "e"]);
  expect(shownKeys(all, true, true)).toEqual(["c"]);
  // Down from a skips the hidden b; up from e skips the hidden d; at an end it stays.
  expect.soft(stepKey(keys, noDrops, "a", 1)).toBe("c");
  expect.soft(stepKey(keys, noDrops, "e", -1)).toBe("c");
  expect.soft(stepKey(keys, noDrops, "e", 1)).toBe("e");
  // From a line the filters hide, to the nearest one shown that way, or the last one shown.
  expect.soft(stepKey(keys, noDrops, "b", 1)).toBe("c");
  expect.soft(stepKey(keys, noDrops, "d", -1)).toBe("c");
  expect.soft(stepKey(keys, ["c"], "d", 1)).toBe("c");
  expect(stepKey(keys, [], "a", 1)).toBe("a");
});

it("goes through every take with T, not back and forth between the first two", async () => {
  const { takeAfter } = await pageFunctions("takeAfter");
  // The server lists the take in the cut first and puts the one just replaced right after it.
  let listed = ["A", "B", "C"], seen: string[] = [];
  const inTheCut: string[] = [];
  for (let press = 0; press < 6; press++) {
    const { j, tried } = takeAfter(listed, seen);
    const chosen = listed[j]!;
    listed = [chosen, listed[0]!, ...listed.filter((_, i) => i !== 0 && i !== j)];
    seen = tried;
    inTheCut.push(chosen);
  }
  expect(inTheCut.slice(0, 2)).toEqual(["B", "C"]);
  expect(new Set(inTheCut.slice(2, 5))).toEqual(new Set(["A", "B", "C"]));
  // Another line's takes start a round of their own.
  expect(takeAfter(["X", "Y"], seen).j).toBe(1);
});

it("keeps the shortcuts working while a filter checkbox has the focus, and says what went wrong", async () => {
  const html = await page();
  // Before: `e.target.matches("input")` returned for the two checkboxes, so after a click on one every key was dead.
  expect.soft(html).not.toMatch(/if \(e\.target\.matches\("input"\)/);
  expect.soft(html).toMatch(/input:not\(\[type=checkbox\]\)/);
  // A server that is gone, an answer that is not JSON, a click while the last change is still being saved, a clip that will not play.
  expect.soft(html).toMatch(/review server is not answering/);
  expect.soft(html).toMatch(/cannot read \(HTTP/);
  expect.soft(html).toMatch(/Still saving the last change/);
  expect.soft(html).toMatch(/video\.addEventListener\("error"/);
  expect(html).not.toMatch(/play\(\)\.catch\(\(\) => \{\}\)/);
});
