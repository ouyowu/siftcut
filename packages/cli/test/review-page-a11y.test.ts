import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

// The review page for someone who does not use a mouse, or does not see colour as most do. (SC-04, items 9–16.)
const html = () => readFile(new URL("../src/review-page.html", import.meta.url), "utf8");

/** WCAG 2.1 contrast of two colours written #rgb or #rrggbb. */
const contrast = (a: string, b: string) => {
  const lum = (hex: string) => {
    const h = hex.slice(1).length === 3 ? [...hex.slice(1)].map((c) => c + c).join("") : hex.slice(1);
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const colours = async () => {
  const root = /:root\{[^}]*\}/.exec(await html())![0];
  const of = (name: string) => { const m = new RegExp(`--${name}:light-dark\\((#[0-9a-f]+),(#[0-9a-f]+)\\)`).exec(root)!; return { light: m[1]!, dark: m[2]! }; };
  return { bg: of("bg"), ink: of("ink"), mute: of("mute"), soft: of("soft"), red: of("red"), keep: of("keep") };
};

it("has text a reader can make out on every background it stands on, light and dark", async () => {
  const c = await colours();
  for (const mode of ["light", "dark"] as const) {
    // Red and grey words stand on the page and on a selected or hovered line (--soft); 4.5 is WCAG AA for text this size.
    for (const fg of ["ink", "mute", "red"] as const) for (const bg of ["bg", "soft"] as const)
      expect.soft(contrast(c[fg][mode], c[bg][mode]), `${fg} on ${bg}, ${mode}`).toBeGreaterThanOrEqual(4.5);
  }
});

it("tells a line to check from a kept one on the strip by more than its colour, and marks the selected one in ink", async () => {
  const page = await html();
  // Dark mode: the two colours side by side are 2.6:1, too close to tell by colour alone.
  expect.soft(page).toMatch(/\.strip button\.review\{background:repeating-linear-gradient/);
  expect(page).toMatch(/\.strip button\.on\{outline:3px solid var\(--ink\)/);
});

it("lets the keyboard reach the strip, one stop in the tab order, and says which line each piece is", async () => {
  const page = await html();
  expect.soft(page).toMatch(/id="strip" role="group" aria-label="The cut, line by line"/);
  expect.soft(page).toMatch(/<button type="button" data-key="\$\{esc\(l\.key\)\}"/);
  // (SC-25: the stop is the selected line's, or the first piece's when the selected line is left out; what it does
  // is tested in review-page-swap.test.ts.)
  expect.soft(page).toMatch(/tabindex="\$\{l\.key === tabStop \? 0 : -1\}"/);
  expect.soft(page).toMatch(/aria-current="\$\{l\.key === sel\}"/);
  expect.soft(page).not.toMatch(/<i data-key/);
  expect(page).toMatch(/<em aria-hidden="true"><\/em>Kept/);
});

it("offers the frames of a contact sheet as buttons, not only as places to click on a picture", async () => {
  const page = await html();
  expect.soft(page).toMatch(/data-sheet-time="\$\{t\}"/);
  expect(page).toMatch(/b\.dataset\.sheetTime/);
});

it("names every button by the line or take it acts on", async () => {
  const page = await html();
  for (const what of ["Move up", "Move down", "Play take", "Use take", "Mark as checked", "Shorten pause", "Lengthen pause", "Keep all of pause"]) expect.soft(page, what).toMatch(new RegExp(`aria-label="[^"]*${what}`));
  expect.soft(page).toMatch(/aria-label="\$\{l\.state === "drop" \? "Keep" : "Leave out"\}: \$\{about\}"/);
  expect.soft(page).toMatch(/class="words" role="group" aria-label="Words of this line: cut out, or put back"/);
  expect(page).toMatch(/aria-label="\$\{esc\(p\.out \? `Put back: \$\{p\.text\}` : `Cut out: \$\{p\.text\}`\)\}"/);
});

it("keeps signs out of what a screen reader says, and names the player", async () => {
  const page = await html();
  expect.soft(page).toMatch(/<video id="video"[^>]*aria-label="The cut"[^>]*aria-describedby="capt"/);
  expect.soft(page).toMatch(/<span aria-hidden="true">▶<\/span> Play cut/);
  expect.soft(page).toMatch(/<span aria-hidden="true">❚❚<\/span> Pause/);
  expect(page).not.toMatch(/textContent = "▶ Play cut"|textContent = "❚❚ Pause"/);
});

it("has a main landmark, named groups, and an alert that is always an alert", async () => {
  const page = await html();
  expect.soft(page).toMatch(/<main class="grid">[\s\S]*<\/main>/);
  expect.soft(page).toMatch(/class="filters" role="group" aria-label="Which lines are shown"/);
  expect.soft(page).toMatch(/id="problems" role="region" aria-label="Problems of the cut"/);
  expect.soft(page).toMatch(/id="alert" role="alert"/);
  // The role of the message line is never switched: a reader may drop what is said while it changes.
  expect(page).not.toMatch(/setAttribute\("role"/);
});

it("puts the keyboard where the selection goes, and shows where the keyboard is", async () => {
  const page = await html();
  expect.soft(page).toMatch(/aria-current="\$\{l\.key === sel\}" tabindex="-1"/);
  expect.soft(page).toMatch(/input:focus-visible/);
  expect.soft(page).toMatch(/li:focus-visible/);
  // After a redraw: the same button, else another of the line that can be pressed, else the line.
  expect(page).toMatch(/button:not\(:disabled\)/);
});
