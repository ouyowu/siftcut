import { describe, expect, it } from "vitest";
import * as t from "../src/time/rational.ts";

describe("rational time", () => {
  it("normalizes sign and reduces", () => {
    expect(t.rat(2002, -60000)).toEqual({ num: -1001n, den: 30000n });
  });

  it("parses ffprobe frame rates", () => {
    expect(t.parseRational("30000/1001")).toEqual({ num: 30000n, den: 1001n });
    expect(t.parseRational("60")).toEqual({ num: 60n, den: 1n });
    expect(t.parseRational("0/0")).toBeNull();
    expect(t.parseRational("abc")).toBeNull();
  });

  it("does exact arithmetic where floats drift", () => {
    const fd = t.frameDuration(t.rat(30000, 1001));
    let total = t.rat(0);
    for (let i = 0; i < 108_000; i++) total = t.add(total, fd); // one hour of NTSC frames
    expect(t.toString(total)).toBe("18018/5");
    expect(t.secondsToFrames(total, t.rat(30000, 1001))).toBe(108_000n);
  });

  it("snaps seconds to nearest frame", () => {
    const fps = t.rat(24000, 1001);
    expect(t.secondsToFrames(t.fromSecondsFloat(1.0), fps)).toBe(24n); // 23.976 frames -> 24
    expect(t.secondsToFrames(t.rat(0), fps)).toBe(0n);
    expect(t.secondsToFrames(t.rat(-1), t.rat(30))).toBe(-30n);
  });

  it("formats FCPXML time", () => {
    expect(t.toFcpxmlTime(t.framesToSeconds(3n, t.rat(30000, 1001)))).toBe("1001/10000s");
    expect(t.toFcpxmlTime(t.rat(5))).toBe("5s");
  });

  it("compares", () => {
    expect(t.cmp(t.rat(1, 3), t.rat(1, 2))).toBe(-1);
    expect(t.eq(t.rat(2, 4), t.rat(1, 2))).toBe(true);
  });
});
