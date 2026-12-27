import { describe, expect, it } from "vitest";
import { formatCube, parseCube } from "../src/color/lut.ts";
import { placedMarkers, toMarkersEdl } from "../src/export/markers-edl.ts";
import type { Timeline } from "../src/export/timeline.ts";
import { dropSoundTags, groupSentences, type Word } from "../src/transcribe/whisper.ts";

// Edges of pure functions that nothing else pins down. No footage, no files written.

const IDENTITY_2 = ["0 0 0", "1 0 0", "0 1 0", "1 1 0", "0 0 1", "1 0 1", "0 1 1", "1 1 1"];
const cube = (...lines: string[]) => `${lines.join("\n")}\n`;

describe("parseCube: a LUT file someone else wrote", () => {
  // Guards: a user's own .cube with comments, Windows line ends and a quoted title must load, not be refused.
  it("reads comments, CRLF line ends, a quoted title and a comment after a row", () => {
    const lut = parseCube(["# made elsewhere", 'TITLE "My look"', "LUT_3D_SIZE 2", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1", "", ...IDENTITY_2.slice(0, 7), "1 1 1 # white"].join("\r\n"));
    expect(lut.size).toBe(2);
    expect(lut.title).toBe("My look");
    expect([...lut.data.slice(-3)]).toEqual([1, 1, 1]);
  });

  // Guards: a damaged file must stop with a reason, not become a LUT that tints every clip.
  it.each([
    ["a row of two numbers", cube("LUT_3D_SIZE 2", ...IDENTITY_2.slice(0, 7), "1 1"), /Invalid \.cube row/],
    ["a row of four numbers", cube("LUT_3D_SIZE 2", ...IDENTITY_2.slice(0, 7), "1 1 1 1"), /Invalid \.cube row/],
    ["a number that is not one", cube("LUT_3D_SIZE 2", ...IDENTITY_2.slice(0, 7), "1 1 1e999"), /Invalid \.cube row/],
    ["a row too few", cube("LUT_3D_SIZE 2", ...IDENTITY_2.slice(0, 7)), /has 7 entries, expected 8/],
    ["a row too many", cube("LUT_3D_SIZE 2", ...IDENTITY_2, "0 0 0"), /has 9 entries, expected 8/],
    ["no size", cube(...IDENTITY_2), /no LUT_3D_SIZE/],
    ["a size of one", cube("LUT_3D_SIZE 1", "0 0 0"), /grid size/],
    ["a size that is not whole", cube("LUT_3D_SIZE 2.5", ...IDENTITY_2), /grid size/],
    ["a domain other than 0 to 1", cube("LUT_3D_SIZE 2", "DOMAIN_MAX 2 2 2", ...IDENTITY_2), /DOMAIN 0–1/],
  ])("refuses %s", (_, text, message) => {
    expect(() => parseCube(text)).toThrow(message);
  });

  // Guards: a title with a quote in it must not produce a file parseCube (or Resolve) cannot read back.
  it("writes a title with quotes in it so that it reads back", () => {
    const back = parseCube(formatCube({ size: 2, data: Float32Array.from(IDENTITY_2.join(" ").split(" ").map(Number)), title: 'the "warm" one' }));
    expect(back.title).toBe("the 'warm' one");
    expect(back.data).toHaveLength(24);
  });
});

/** Only what placedMarkers and toMarkersEdl read. */
const timeline = (duration: bigint, pieces: { offset: bigint; at: bigint[] }[], extra: Partial<{ title: string; note: string; review: boolean }> = {}): Timeline =>
  ({
    name: "t",
    fps: { num: 30n, den: 1n },
    duration,
    pieces: pieces.map((p) => ({ offset: p.offset, markers: p.at.map((at, i) => ({ at, title: extra.title ?? `m${i}`, note: extra.note ?? "", review: extra.review ?? false })) })),
  }) as unknown as Timeline;

describe("markers for Resolve: one frame each", () => {
  // Guards: Resolve keeps one marker a frame; two on the same frame in the middle of a cut would lose one.
  it("moves markers that share a frame onto the frames after it, in order", () => {
    const placed = placedMarkers(timeline(100n, [{ offset: 10n, at: [0n, 0n, 0n] }]));
    expect(placed.map((m) => [m.frame, m.title])).toEqual([[10n, "m0"], [11n, "m1"], [12n, "m2"]]);
  });

  // Guards: a marker pushed along must not land on the next piece's own marker either.
  it("keeps pushing when the next piece's marker is in the way", () => {
    const placed = placedMarkers(timeline(100n, [{ offset: 10n, at: [0n, 0n] }, { offset: 11n, at: [0n] }]));
    expect(placed.map((m) => m.frame)).toEqual([10n, 11n, 12n]);
  });

  // Guards: pieces are not always in timeline order (B-roll, titles); the EDL has to be.
  it("orders markers by where they sit, not by the order of the pieces", () => {
    const placed = placedMarkers(timeline(100n, [{ offset: 50n, at: [0n] }, { offset: 5n, at: [0n] }]));
    expect(placed.map((m) => m.frame)).toEqual([5n, 50n]);
  });

  // Guards: more markers than frames cannot each have a frame; none may be written past the end.
  it("never places a marker outside the timeline, however many there are", () => {
    const placed = placedMarkers(timeline(3n, [{ offset: 0n, at: [0n, 1n, 2n, 2n, 2n] }]));
    expect(placed.map((m) => m.frame)).toEqual([0n, 1n, 2n]);
  });

  it("makes a review marker red and any other green", () => {
    expect(placedMarkers(timeline(10n, [{ offset: 0n, at: [0n] }], { review: true }))[0]!.color).toBe("Red");
    expect(placedMarkers(timeline(10n, [{ offset: 0n, at: [0n] }]))[0]!.color).toBe("Green");
  });

  // Guards: "|" separates the fields of an EDL comment line; a reason with one in it would be cut off in Resolve.
  it("takes | and line breaks out of a marker's title and note", () => {
    const edl = toMarkersEdl(timeline(10n, [{ offset: 0n, at: [0n] }], { title: "Keep | best\ntake", note: "clip A|B" }))!;
    const line = edl.split("\n").find((l) => l.includes("|M:"))!;
    // Each "|" and each line break becomes a space, so the line still has exactly its three field separators.
    expect(line).toBe("clip A B |C:ResolveColorGreen |M:Keep   best take |D:1");
    expect(line.split("|")).toHaveLength(4);
  });

  it("writes no EDL at all when there is nothing to mark", () => {
    expect(toMarkersEdl(timeline(10n, [{ offset: 0n, at: [] }]))).toBeNull();
  });
});

const words = (...texts: string[]): Word[] => texts.map((text, i) => ({ text, start: i, end: i + 0.5 }));
const said = (ws: Word[]) => ws.map((w) => w.text);

describe("dropSoundTags: what whisper writes for sounds", () => {
  // Guards: a tag spread over several words ("[NON-ENGLISH", "SPEECH]") goes as a whole, and the words around it stay.
  it("takes out a tag that runs over several words and keeps the words around it", () => {
    expect(said(dropSoundTags(words("Hello", "[NON-ENGLISH", "SPEECH]", "there")))).toEqual(["Hello", "there"]);
  });

  // Guards: a tag whisper never closed must not swallow the rest of the clip's speech.
  it("drops only the start of a tag that is never closed", () => {
    expect(said(dropSoundTags(words("Okay", "[music", "and", "then", "we", "went", "to", "the", "market")))).toEqual(["Okay", "and", "then", "we", "went", "to", "the", "market"]);
  });

  // Guards: kept words keep their own times, which the cut points are made from.
  it("leaves the times of the words it keeps alone", () => {
    const out = dropSoundTags(words("(upbeat", "music)", "Welcome"));
    expect(out).toEqual([{ text: "Welcome", start: 2, end: 2.5 }]);
  });

  // Guards: a full stop left over from a tag still ends the sentence before it, so two lines do not run into one.
  it("gives a full stop left by a tag to the word before", () => {
    expect(said(dropSoundTags(words("We", "arrived", "(applause).", "Next")))).toEqual(["We", "arrived.", "Next"]);
  });

  it("takes out music notes and keeps what is sung between them", () => {
    expect(said(dropSoundTags(words("♪", "la", "la", "♪")))).toEqual(["la", "la"]);
  });
});

describe("groupSentences: where one line ends", () => {
  const w = (text: string, start: number, end: number): Word => ({ text, start, end });

  // Guards: a line ends at its full stop even when a closing quote or bracket follows it.
  it("ends a sentence at a full stop followed by a closing quote", () => {
    const s = groupSentences([w("He", 0, 0.2), w('said "go."', 0.2, 0.6), w("Then", 0.7, 0.9)]);
    expect(s.map((x) => x.text)).toEqual(['He said "go."', "Then"]);
  });

  // Guards: Chinese is joined without spaces and ends on its own full stop.
  it("joins Chinese without spaces and ends on 。", () => {
    const s = groupSentences([w("今天", 0, 0.3), w("出发。", 0.3, 0.6), w("好", 0.7, 0.8)]);
    expect(s.map((x) => x.text)).toEqual(["今天出发。", "好"]);
  });

  // Guards: the pause that splits a line is longer than 0.7 s, not equal to it; a sentence's times are its first and last word's.
  it("splits on a pause longer than the limit and not on one exactly at it", () => {
    const s = groupSentences([w("one", 0, 1), w("two", 1.7, 2), w("three", 2.8, 3)]);
    expect(s.map((x) => [x.text, x.start, x.end])).toEqual([["one two", 0, 2], ["three", 2.8, 3]]);
  });

  // Guards: the voice detector can end a line where there is no punctuation and no long pause.
  it("splits where it is told to", () => {
    const s = groupSentences(words("a", "b", "c"), { maxGapSec: 10, splitAfter: (i) => i === 0 });
    expect(s.map((x) => x.text)).toEqual(["a", "b c"]);
  });

  it("returns nothing for no words", () => {
    expect(groupSentences([])).toEqual([]);
  });
});
