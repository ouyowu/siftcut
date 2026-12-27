import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

// What the review page says: one word for one thing, sentences that end, names the user knows. (SC-04, items 1–8.)
const html = () => readFile(new URL("../src/review-page.html", import.meta.url), "utf8");
const fn = async (name: string) => {
  const body = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`).exec(await html())?.[0];
  expect(body, `the page has no ${name}()`).toBeTruthy();
  return new Function(`${body}; return ${name};`)() as (...a: any[]) => string;
};

it("does not call what is left out 'kept'", async () => {
  const page = await html();
  expect(page).not.toMatch(/left out, all kept here/);
  expect(page).toMatch(/left out, nothing deleted/);
});

it("has one name for a line to check, and a filter that says what it filters", async () => {
  const page = await html();
  expect.soft(page).not.toMatch(/Check this|check this|Only what to check/);
  expect.soft(page).toMatch(/<em class="r" aria-hidden="true"><\/em>To check</);
  expect.soft(page).toMatch(/Only lines to check/);
  expect(page).toMatch(/"To check" : "Keep"/);
});

it("says where the export went, and ends its sentences", async () => {
  const exported = await fn("exported");
  const files = ["/home/me/.cache/siftcut/projects/trip-1/export/preflight.json", "/home/me/.cache/siftcut/projects/trip-1/export/timeline.fcpxml"];
  const pass = exported({ files, warnings: [], preflight: { status: "pass", exitCode: 0, file: files[0], gaps: [] } });
  expect.soft(pass).toBe("Wrote 2 files to /home/me/.cache/siftcut/projects/trip-1/export. Preflight: pass.");
  expect.soft(pass).not.toMatch(/manifest/);
  // A gap's own words come without a full stop; the sentence after it must not run on from them.
  const draft = exported({ files, warnings: [], preflight: { status: "draft", exitCode: 2, file: files[0], gaps: ["segments[2]: say why it is there"] } });
  expect.soft(draft).toMatch(/the first: segments\[2\]: say why it is there\. All of them are listed in /);
  expect.soft(exported({ files, warnings: [], preflight: { status: "draft", exitCode: 2, file: files[0], gaps: ["x: ends itself."] } })).toMatch(/ends itself\. All of them/);
  expect(exported({ files, warnings: [], preflight: { status: "draft", exitCode: 2, file: files[0], gaps: [] } })).toMatch(/0 gaps still open\. All of them/);
});

it("writes commands as commands, names siftcut go too, and a clip by its file", async () => {
  const page = await html();
  const script = page.split("<script>")[1]!;
  // The messages are shown as plain text: a backquote would be shown as a backquote.
  const said = [...script.matchAll(/(?:say|new Error)\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]!);
  expect(said.length).toBeGreaterThan(10);
  expect.soft(said.filter((s) => s.includes("\\`") || /(^|[^$])`/.test(s))).toEqual([]);
  expect.soft(page).toMatch(/"siftcut review" \(or "siftcut go"\) is still running/);
  expect.soft(page).not.toMatch(/make it anew/);
  // The clip that will not play is named by its file, not by the id the program keeps.
  expect(page).toMatch(/The review copy of \$\{name\} could not be played/);
});

it("tells an empty cut from filters that hide everything, and says what to do about a missing copy", async () => {
  const page = await html();
  expect.soft(page).toMatch(/No lines match the current filters\./);
  expect.soft(page).toMatch(/This cut has no lines yet\./);
  expect(page).toMatch(/id="nomedia" hidden>No review copy of this clip\. [^<]*siftcut review/);
});

it("names the undo key of every keyboard, and writes Shift the way the buttons' hints do", async () => {
  const page = await html();
  expect.soft(page).toMatch(/<kbd>⌘Z<\/kbd> or <kbd>Ctrl\+Z<\/kbd> undo/);
  expect(page).not.toMatch(/⇧/);
});

it("ends every message with a full stop, and shows a take by its file", async () => {
  const page = await html();
  expect.soft(page).toMatch(/`Back in the line: \$\{p\.text\}\.`/);
  expect.soft(page).toMatch(/esc\(k\.file \|\| k\.clipId\)/);
  expect(page).not.toMatch(/T again goes on to the next, the others are listed to swap back/);
});

it("does not tell the user to fix what only makes the export a draft", async () => {
  const page = await html();
  expect.soft(page).not.toMatch(/Fix \$\{[^}]*\} before exporting/);
  expect(page).toMatch(/export as a draft/);
});
