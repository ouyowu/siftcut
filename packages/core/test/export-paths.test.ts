import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { buildTimeline, toFcpxml, toOtio, toXmeml, type ExportMedia } from "../src/export/index.ts";
import type { CutPlan, CutSegment } from "../src/plan/index.ts";
import { parseRational } from "../src/time/rational.ts";

// The docs said paths with <>, ' and the like are written correctly in every format; the tests had those characters
// only in a marker's text and in one probed file name, never in the path of a file on a timeline. (SC-09, clue 16.)
const PATHS = [
  "/footage/Tom's <best> takes/it's <b>fine</b> & done.mp4",
  "/footage/a>b<c/'quoted'.mov",
  "/footage/法会 'day 1' <draft>/clip #1 100% \"final\".mp4",
];
const media = (clipId: string, path: string): ExportMedia =>
  ({ clipId, path, fps: parseRational("25")!, frames: 500n, width: 1920, height: 1080, audioChannels: 2, audioRate: 48000, startFrame: 0n, color: "sdr" }) as unknown as ExportMedia;
const seg = (clipId: string): CutSegment => ({ clipId, sentenceIds: ["s1"], start: 1, end: 3, reason: "x", confidence: 1, takeRank: null, alternatives: [], review: false });
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&");
const fromUrl = (url: string) => decodeURIComponent(url.replace(/^file:\/\/(localhost)?/, ""));
const wellFormed = (xml: string) => {
  const r = spawnSync("xmllint", ["--noout", "-"], { input: xml, encoding: "utf8" });
  return r.error ? "xmllint not installed" : r.status === 0 ? "" : r.stderr.slice(0, 300);
};

it.each(PATHS)("writes a file whose path has quotes and angle brackets so that every format reads it back: %s", (path) => {
  const t = buildTimeline({ params: { aspect: "16:9" }, segments: [seg("a")] } as unknown as CutPlan, new Map([["a", media("a", path)]]), { name: "t" });
  // FCPXML: the asset's src, an attribute.
  const fcpxml = toFcpxml(t);
  const src = /<media-rep[^>]*\ssrc="([^"]*)"/.exec(fcpxml)?.[1] ?? /<asset [^>]*\ssrc="([^"]*)"/.exec(fcpxml)?.[1];
  expect.soft(src, "no src in the FCPXML").toBeTruthy();
  expect.soft(fromUrl(unxml(src ?? ""))).toBe(path);
  expect.soft(wellFormed(fcpxml)).toMatch(/^$|not installed/);
  // Premiere's XML: the pathurl, an element's text.
  const xmeml = toXmeml(t);
  const pathurl = /<pathurl>([^<]*)<\/pathurl>/.exec(xmeml)?.[1];
  expect.soft(pathurl, "no pathurl in the Premiere XML").toBeTruthy();
  expect.soft(fromUrl(unxml(pathurl ?? ""))).toBe(path);
  expect.soft(wellFormed(xmeml)).toMatch(/^$|not installed/);
  // OTIO: JSON, and the target_url is the path as it is, not a URL (JSON carries every character).
  const urls: string[] = [];
  JSON.stringify(JSON.parse(toOtio(t)), (k, v) => (k === "target_url" && typeof v === "string" && urls.push(v), v));
  expect.soft(urls.length).toBeGreaterThan(0);
  for (const u of urls) expect.soft(u).toBe(path);
  // The name shown in the editor is the file's own, without its ending.
  const name = /<asset [^>]*\sname="([^"]*)"/.exec(fcpxml)?.[1];
  expect(unxml(name ?? "")).toBe(path.split("/").pop()!.replace(/\.[^.]+$/, ""));
});
