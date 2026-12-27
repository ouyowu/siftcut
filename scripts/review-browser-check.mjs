/**
 * Drives the review page in headless Chrome against a real `siftcut review` server. Not part of the test suite.
 *
 *   node --import tsx scripts/review-browser-check.setup.ts <empty-work-folder>     # once: a small project with a cut
 *   PLAYWRIGHT_CORE=<folder holding node_modules/playwright-core> [SIFTCUT_BIN=<an installed siftcut>] [SIFTCUT_WAIT_SEC=900] \
 *     node scripts/review-browser-check.mjs <work-folder>/manifest.json [screenshot-folder]
 *
 * Uses the Chrome installed on this computer (channel "chrome"); playwright-core is not a dependency of SiftCut.
 * It edits the cut_plan.json of that work folder and exports beside it: use a throwaway project.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [manifest, shots] = process.argv.slice(2);
if (!manifest) { console.error("usage: review-browser-check.mjs <manifest.json> [screenshot-folder]"); process.exit(64); }
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE ?? root, "x.js"))("playwright-core");

// SIFTCUT_BIN: an installed siftcut (the release package) instead of this repository's source.
const env = { ...process.env, SIFTCUT_RESOLVE: "off" };
const server = process.env.SIFTCUT_BIN
  ? spawn(process.env.SIFTCUT_BIN, ["review", manifest, "--no-open", "--port", "0"], { env })
  : spawn(process.execPath, ["--import", "tsx", join(root, "packages/cli/src/index.ts"), "review", manifest, "--no-open", "--port", "0"], { cwd: root, env });
let waiting;
const url = await new Promise((resolve, reject) => {
  let text = "";
  const read = (d) => { text += d; const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(text); if (m) resolve(m[0]); };
  server.stdout.on("data", read); server.stderr.on("data", read);
  server.on("exit", (c) => reject(new Error(`siftcut review stopped (${c}): ${text}`)));
  // The first time, the review copies of every clip are made: minutes on a folder of 4K footage.
  const wait = Number(process.env.SIFTCUT_WAIT_SEC ?? 900);
  waiting = setTimeout(() => reject(new Error(`no address after ${wait} s: ${text}`)), wait * 1000);
});

clearTimeout(waiting);
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector("li[data-key]");
  const sel = () => page.evaluate(() => document.querySelector("li.sel")?.dataset.key ?? null);
  const state = (key) => page.evaluate((k) => [...document.querySelectorAll("li[data-key]")].find((l) => l.dataset.key === k)?.className.split(" ")[0] ?? "hidden", key);
  const toast = () => page.evaluate(() => document.getElementById("toast").textContent);
  const settle = () => page.waitForFunction(() => !document.getElementById("toast").textContent.startsWith("Exporting"), null, { timeout: 180_000 }).then(() => page.waitForTimeout(150));
  const press = async (k) => { await page.keyboard.press(k); await settle(); };

  // 1. Up and down.
  await page.locator("li[data-key]").first().click();
  const first = await sel();
  await press("ArrowDown");
  const second = await sel();
  check("ArrowDown moves to the next line", second && second !== first, `${first} → ${second}`);
  await press("ArrowUp");
  check("ArrowUp moves back", (await sel()) === first);

  // 1b. Without a mouse: the strip is one stop for Tab, its pieces are buttons that say which line they are; the
  // arrows take the keyboard along with the selection; a contact sheet's frames can be chosen by button.
  const strip = await page.evaluate(() => { const b = [...document.querySelectorAll("#strip button")]; return { n: b.length, stops: b.filter((x) => x.tabIndex === 0).length, current: b.filter((x) => x.getAttribute("aria-current") === "true").length, named: b.every((x) => (x.getAttribute("aria-label") ?? "").length > 4) }; });
  check("the strip's pieces are buttons with names, one of them in the tab order", strip.n > 0 && strip.stops === 1 && strip.current === 1 && strip.named, JSON.stringify(strip));
  await page.locator("li.sel [data-toggle]").focus();
  await page.keyboard.press("ArrowDown");
  check("ArrowDown takes the keyboard to the line it selects", await page.evaluate(() => document.activeElement === document.querySelector("#list li.sel")), await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`));
  await page.keyboard.press("ArrowUp");
  const withSheet = page.locator("li.sel [data-sheet-time]");
  if (await withSheet.count()) {
    await withSheet.last().focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    check("a frame of the contact sheet is played from by its button", /^Playing .* from \d+:\d\d\.$/.test(await toast()), await toast());
    await page.keyboard.press(" ");
  } else console.log("SKIP  a frame of the contact sheet is played from by its button  (the first line has no contact sheet)");
  check("an error is said by an element that is always an alert", await page.evaluate(() => document.getElementById("alert")?.getAttribute("role") === "alert" && document.getElementById("toast").getAttribute("role") === "status"));
  await page.locator("li[data-key]").first().locator(".txt").click();

  // 2. Leave out and keep with D; undo.
  const kept = await page.evaluate(() => [...document.querySelectorAll("li[data-key]")].find((l) => !l.classList.contains("drop"))?.dataset.key);
  await page.locator(`li[data-key="${kept}"] .txt`).click();
  const before = await state(kept);
  await press("d");
  check("D leaves the line out", (await state(kept)) === "drop", `${before} → ${await state(kept)}; ${await toast()}`);
  await press("d");
  check("D again brings it back", (await state(kept)) !== "drop", await state(kept));
  await press("d");
  await press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  check("Undo brings back what was left out", (await state(kept)) !== "drop", await toast());

  // 3. A filter checkbox with the focus: the keys go on working, and never land on a hidden line.
  await press("d"); // one line left out, to be hidden
  await page.locator("#showDrop").click();
  const hidden = await state(kept);
  await page.locator("#showDrop").focus();
  const seen = new Set();
  for (let i = 0; i < 40; i++) { await page.keyboard.press("ArrowDown"); seen.add(await sel()); }
  for (let i = 0; i < 40; i++) { await page.keyboard.press("ArrowUp"); seen.add(await sel()); }
  const shown = new Set(await page.evaluate(() => [...document.querySelectorAll("li[data-key]")].map((l) => l.dataset.key)));
  check("left-out lines are hidden by the filter", hidden === "hidden");
  check("keys work with the checkbox focused", seen.size > 1, `${seen.size} lines reached`);
  check("arrows never select a hidden line", [...seen].every((k) => shown.has(k)), [...seen].filter((k) => !shown.has(k)).join(","));
  await page.locator("#showDrop").click();
  await press(process.platform === "darwin" ? "Meta+z" : "Control+z");

  // 3b. With left-out lines hidden, leaving a line out does not leave the selection on it.
  await page.locator("#showDrop").click();
  const goes = await page.evaluate(() => [...document.querySelectorAll("li[data-key]")].find((l) => !l.classList.contains("drop"))?.dataset.key);
  await page.locator(`li[data-key="${goes}"] .txt`).click();
  await press("d");
  check("after leaving a line out with left-out lines hidden, the selection is on a shown line", (await sel()) !== goes && (await sel()) !== null, `${goes} → ${await sel()}`);
  await page.locator("#showDrop").click();
  await press(process.platform === "darwin" ? "Meta+z" : "Control+z");

  // 3d. A filter ticked while a line it hides is selected: D (the focus still on the checkbox) leaves that line alone.
  const hide = await page.evaluate(() => [...document.querySelectorAll("li[data-key]")].find((l) => !l.classList.contains("drop") && !l.classList.contains("review"))?.dataset.key);
  if (hide) {
    await page.locator(`li[data-key="${hide}"] .txt`).click();
    await page.locator("#onlyRev").click();
    await page.locator("#onlyRev").focus();
    await press("d");
    await page.locator("#onlyRev").click();
    check("D does nothing to a line the filter has just hidden", (await state(hide)) !== "drop", `${hide} is ${await state(hide)}`);
  } else console.log("SKIP  D does nothing to a line the filter has just hidden  (every kept line is one to check)");

  // 3e. Two pages open on the same cut both leave out "the first shot": the second is refused, and only one shot goes.
  const other = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await other.goto(url);
  await other.waitForSelector("li[data-key]");
  const keptCount = (p) => p.evaluate(() => document.querySelectorAll("li[data-key]:not(.drop)").length);
  const firstKept = (p) => p.evaluate(() => { const l = [...document.querySelectorAll("li[data-key]")].find((x) => !x.classList.contains("drop")); l.querySelector(".txt").click(); return l.dataset.key; });
  await page.reload();
  await page.waitForSelector("li[data-key]");
  const was = await keptCount(page);
  await firstKept(page);
  await firstKept(other);
  await page.keyboard.press("d");
  await settle();
  await other.keyboard.press("d");
  await other.waitForTimeout(600);
  const told = await other.evaluate(() => document.getElementById("toast").textContent);
  check("a second page working on the old cut is refused and told to look again", /has changed since this page loaded/.test(told), told);
  check("and only one shot was left out", (await keptCount(other)) === was - 1, `${was} → ${await keptCount(other)} kept`);
  await other.close();
  await page.reload();
  await page.waitForSelector("li[data-key]");
  await page.locator("li.drop [data-toggle]").first().click();
  await settle();

  // 3c. O marks a line to check as checked; a button keeps the keyboard focus when the list is drawn anew.
  const toCheck = () => page.evaluate(() => Number(document.getElementById("rev").textContent));
  const rev = await page.evaluate(() => document.querySelector("li.review")?.dataset.key);
  if (rev) {
    await page.locator(`li[data-key="${rev}"] .txt`).click();
    const n = await toCheck();
    await press("o");
    check("O marks the line checked", (await toCheck()) === n - 1, `${n} → ${await toCheck()} to check`);
    await press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  }
  const mover = page.locator('li[data-key]:not(.drop) button[data-move="1"]').first();
  await mover.focus();
  await page.keyboard.press("Enter");
  await settle();
  check("a button keeps the keyboard focus after its click redraws the list", await page.evaluate(() => document.activeElement?.dataset?.move === "1"), await page.evaluate(() => document.activeElement?.tagName));
  await press(process.platform === "darwin" ? "Meta+z" : "Control+z");

  // 4. T goes through every take.
  const withTakes = await page.evaluate(() => [...document.querySelectorAll("li[data-key] .why")].map((w) => [w.closest("li").dataset.key, Number(/(\d+) takes\./.exec(w.textContent)?.[1] ?? 0)]).sort((a, b) => b[1] - a[1])[0]);
  if (withTakes?.[1] >= 2) {
    await page.locator(`li[data-key="${withTakes[0]}"] .txt`).click();
    const current = () => page.evaluate(() => document.querySelector("li.sel .take.cur")?.textContent ?? "");
    const inCut = new Set([await current()]);
    for (let i = 0; i < withTakes[1] + 1; i++) { await press("t"); inCut.add(await current()); }
    check(`T reaches all ${withTakes[1]} takes`, inCut.size === withTakes[1], `${inCut.size} different takes were in the cut`);
  } else console.log("SKIP  T reaches all takes  (the project has no line with takes: a montage has none)");

  // 5. Export says pass or draft.
  await page.locator("#exp").click();
  await settle();
  const said = await toast();
  check("after Export the page says pass or draft", /Preflight: pass\.|This is a draft: \d+ gaps? still open.*preflight\.json|The plan is invalid/.test(said), said);
  if (shots) await page.screenshot({ path: join(shots, "review-1280-after-export.png"), fullPage: true });

  // 6. Phone width: nothing wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  // The widest row there is: the one with takes open (its key changed with each take).
  await page.evaluate(() => [...document.querySelectorAll("li[data-key]")].find((l) => / takes\./.test(l.querySelector(".why").textContent))?.querySelector(".txt").click());
  await page.waitForTimeout(200);
  if (withTakes?.[1] >= 2) check("the takes are open for the phone-width check", (await page.locator("li.sel .take").count()) >= 2);
  const wide = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    return { w, scroll: document.documentElement.scrollWidth, over: [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > w + 0.5 || r.left < -0.5); }).map((e) => `${e.tagName.toLowerCase()}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`).slice(0, 8) };
  });
  check("at 390 px nothing is wider than the screen", wide.scroll <= wide.w && !wide.over.length, `scrollWidth ${wide.scroll} of ${wide.w}; ${wide.over.join(" | ")}`);
  const narrow = await page.evaluate(() => Math.round(Math.min(...[...document.querySelectorAll("li[data-key] .txt")].map((t) => t.getBoundingClientRect().width))));
  check("at 390 px a line's words have the row to themselves", narrow > 300, `narrowest ${narrow} px`);
  if (shots) await page.screenshot({ path: join(shots, "review-390.png"), fullPage: true });

  // 7. The server gone: the page says so.
  server.kill();
  await new Promise((r) => server.once("exit", r));
  await page.keyboard.press("n");
  await page.locator("#next").click();
  await page.locator("#undo").evaluate((b) => { b.disabled = false; b.click(); });
  await page.waitForTimeout(600);
  check("with the server gone the page says so", /not answering/.test(await toast()), await toast());
  check("no script error on the page", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
