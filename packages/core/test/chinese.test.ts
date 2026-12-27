import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assignPauses } from "../src/transcribe/align.ts";
import { defaultModel } from "../src/transcribe/index.ts";
import { findRestarts, isRestartCue } from "../src/transcribe/restarts.ts";
import { subtitleLines } from "../src/export/titles.ts";
import { dropKnownHallucinations, groupSentences, joinText, parseWhisperWords, whisperArgs, type Word } from "../src/transcribe/whisper.ts";

// Real whisper.cpp output (large-v3-turbo, -l zh -ml 1, no -sow) on four spontaneous Mandarin recordings
// from PolyAI's MInDS-14 (CC BY 4.0), joined with 1.2 s of silence. One token per segment, no spaces.
const tokens = JSON.parse(readFileSync(join(import.meta.dirname, "data/zh_minds14.whisper-turbo.json"), "utf8"));

describe("Chinese whisper output", () => {
  const words = parseWhisperWords(tokens);

  it("keeps each token a word of its own with its own time, and punctuation on the word before", () => {
    expect(words.length).toBeGreaterThan(40);
    expect(words[0]!.text).toBe("你好,");
    expect(words.every((w) => !/\s/.test(w.text) && w.end >= w.start)).toBe(true);
    for (let i = 1; i < words.length; i++) expect(words[i]!.start).toBeGreaterThanOrEqual(words[i - 1]!.start);
  });

  it("joins the words of a sentence without spaces", () => {
    const text = groupSentences(words).map((s) => s.text).join("");
    expect(text).not.toMatch(/\p{Script=Han} \p{Script=Han}/u);
    for (const line of ["我想要了解一下我的银行账户的余额有多少", "我的账户还有多少钱呢", "我想查询一下我的账户余额"]) expect(text).toContain(line);
  });

  it("splits sentences on Chinese full stops as well", () => {
    const w = (text: string, start: number): Word => ({ text, start, end: start + 0.2 });
    expect(groupSentences([w("好", 0), w("了。", 0.2), w("走", 0.4), w("吧！", 0.6)]).map((s) => s.text)).toEqual(["好了。", "走吧！"]);
  });

  it("SC-37: keeps a dotted name or a decimal that whisper timed in pieces in one sentence, and still ends English sentences", () => {
    const said = (...segments: string[]) =>
      groupSentences(parseWhisperWords({ transcription: segments.map((text, i) => ({ text, offsets: { from: i * 900, to: i * 900 + 800 } })) })).map((s) => s.text);
    expect.soft(said("我们用Node.", "js写的")).toEqual(["我们用Node.js写的"]);
    expect.soft(said("打开www.", "example.", "com看看")).toEqual(["打开www.example.com看看"]);
    expect.soft(said("这个西瓜3.", "5公斤")).toEqual(["这个西瓜3.5公斤"]);
    expect.soft(said(" I", " like", " it.", " then", " we", " left.")).toEqual(["I like it.", "then we left."]);
    expect.soft(said("他说OK.", " let's go")).toEqual(["他说OK.", "let's go"]);
    expect.soft(said("我说OK.", "我们走")).toEqual(["我说OK.", "我们走"]);
    // A transcript made before 0.1.10 does not say whether a space was there: it ends where it always did.
    const w = (text: string, start: number): Word => ({ text, start, end: start + 0.2 });
    expect.soft(groupSentences([w("I", 0), w("left.", 0.2), w("then", 0.4)]).map((s) => s.text)).toEqual(["I left.", "then"]);
  });

  it("SC-37: a long subtitle line does not break inside 1,000 or Node.js", () => {
    for (const [text, whole] of [
      ["我们这次旅行住的酒店一个晚上要1,000元真的很贵", "1,000"],
      ["昨天晚上我们几个人吃饭加起来一共花了12,345,678元", "12,345,678"],
      ["这个网站的后台我们最后决定用Node.js来写比较快", "Node.js"],
      ["这一个大西瓜称出来的重量居然有13.5公斤那么重", "13.5"],
      ["资料都放在我们的网站上面请打开example.com看看", "example.com"],
      // The same with the end of whisper's phrase inside it.
      ["我们这次旅行住的酒店一个晚上要1,\u200b000元真的很贵", "1,000"],
    ] as const) {
      const lines = subtitleLines(text);
      expect.soft(lines.join(""), text).toBe(text.replaceAll("\u200b", ""));
      expect.soft(lines.some((l) => l.includes(whole)), `${whole}: ${lines.join(" | ")}`).toBe(true);
    }
  });
});

describe("Chinese as whisper's own phrases", () => {
  // 175.8 s: 16 MInDS-14 recordings with 0.6–2.5 s of silence between them, transcribed without -ml.
  const recordings = [[0, 7.765], [8.565, 16.501], [18.001, 28.753], [29.353, 32.34], [34.54, 41.623], [42.623, 49.449], [50.149, 56.805], [58.605, 66.2], [67.1, 73.756], [74.956, 92.279], [94.778, 103.056], [103.656, 112.48], [113.879, 122.239], [123.039, 140.788], [142.788, 164.719], [165.819, 174.779]];
  const phrases = parseWhisperWords(JSON.parse(readFileSync(join(import.meta.dirname, "data/zh_minds14_long.whisper-turbo.json"), "utf8")));

  it("keeps each phrase a word of its own, so a sentence is never split inside one", () => {
    expect(phrases.length).toBeGreaterThan(15);
    expect(phrases.map((p) => p.text)).toContain("你好我想要了解一下我的银行账户余额有多少谢谢");
    for (let i = 1; i < phrases.length; i++) expect(phrases[i]!.start).toBeGreaterThanOrEqual(phrases[i - 1]!.end - 0.001);
  });

  it("times the phrases well enough to fall on the right recording", () => {
    // Not exact (whisper's segment times are often early or late), but the middle of most phrases is in its recording.
    const inside = phrases.filter((p) => recordings.some(([a, b]) => (p.start + p.end) / 2 >= a! && (p.start + p.end) / 2 <= b!));
    expect(inside.length / phrases.length).toBeGreaterThan(0.9);
  });
});

describe("joinText", () => {
  it.each([
    ["你好", "世界", "你好世界"],
    ["你好", ",", "你好,"],
    ["你好,", "Osmo", "你好, Osmo"],
    ["Osmo", "很好", "Osmo 很好"],
    ["one", "two", "one two"],
    ["", "two", "two"],
  ])("%j + %j = %j", (a, b, out) => expect(joinText(a, b)).toBe(out));
});

describe("what whisper writes on music in Chinese", () => {
  const w = (texts: string[]) => texts.map((text, i): Word => ({ text, start: i, end: i + 0.5 }));
  const left = (texts: string[]) => dropKnownHallucinations(w(texts)).map((x) => x.text).join("");

  it("drops subtitle credits whole, also when split into tokens", () => {
    // As large-v3-turbo wrote it on a quiet music bed (2026-12-03).
    expect(left(["优优", "独播", "剧场", "——", "YoYo", "Television", "Series", "Exclusive"])).toBe("");
    expect(left(["字幕由", "Amara", ".", "org", "社区提供"])).toBe("");
    expect(left(["请不吝点赞", "订阅", "转发", "打赏支持明镜与点点栏目"])).toBe("");
    // In the middle of real speech (REPORT-ZH-TRANSCRIBE, clip 0003).
    expect(left(["芝", "士", "糖", "中", "文", "字幕", "志愿", "者", "杨", "栋", "梁", "这", "杯"])).toBe("芝士糖这杯");
  });

  it("drops the credits and loops heard on the Japan footage, as whole phrases", () => {
    // SERIES-DATA 2026-12-09: each was one whisper phrase of its own.
    expect(left(["中文字幕:CM 李宗盛", "好吃"])).toBe("好吃");
    expect(left(["中文字幕 李宗盛", "字幕:CM", "作詞・作曲・編曲 初音ミク", "好多鱼"])).toBe("好多鱼");
    expect(left(["这个", "中文字幕:王宏"])).toBe("这个");
    expect(left(["明镜需要您的支持 欢迎订阅明镜"])).toBe("");
    expect(left(["我讨论了我讨论了我讨论了我讨论了优优独播"])).toBe("");
    expect(left(["钥匙", "好,好,好,好,好,好,好,好", "在这"])).toBe("钥匙在这");
  });

  it("keeps the speech around it", () => {
    expect(left(["我们", "到了", "优优独播剧场", "走吧"])).toBe("我们到了走吧");
    expect(left(["这个", "剧场", "很", "大"])).toBe("这个剧场很大");
  });
});

describe("whisper settings per language", () => {
  const o = { modelPath: "m.bin", threads: 2 };
  it("asks Chinese and Japanese for whisper's own phrases, other languages for one word per segment", () => {
    for (const language of ["zh", "ja"]) {
      const a = whisperArgs("in.wav", "out", { ...o, language });
      expect(a).not.toContain("-ml");
      expect(a).not.toContain("-sow");
    }
    expect(whisperArgs("in.wav", "out", { ...o, language: "en" })).toEqual(expect.arrayContaining(["-ml", "1", "-sow"]));
    expect(whisperArgs("in.wav", "out", { ...o, language: "auto" })).toEqual(expect.arrayContaining(["-ml", "1"]));
  });

  it("uses a model that knows the language", () => {
    expect(defaultModel("en")).toBe("base.en");
    expect(defaultModel("zh")).toBe("large-v3-turbo-q5_0");
  });
});

describe("Chinese restart phrases", () => {
  it.each(["重来", "我重来一遍。", "重说", "重新来", "再来一遍", "说错了", "我说错了,重来", "嗯,重新说一下"])("recognises %j", (text) =>
    expect(isRestartCue(text)).toBe(true));

  it.each(["", "好。", "我们重新出发吧", "再来一碗拉面", "等一下我们去吃饭", "等一下", "哎呀", "这个不对外开放"])("leaves %j alone", (text) =>
    expect(isRestartCue(text)).toBe(false));

  it("drops the unfinished line before it, not a finished one", () => {
    const found = (...texts: string[]) => {
      const r = findRestarts(texts.map((text, i) => ({ id: String(i), text })), (t) => /^[嗯呃]\W*$/.test(t));
      return texts.map((_, i) => r.get(String(i))?.kind ?? "-").join(" ");
    };
    expect(found("我们现在在京都,", "说错了,", "我们现在在大阪。")).toBe("unfinished cue -");
    expect(found("今天天气很好。", "重来。")).toBe("- cue");
    // "不对不对" only right after an unfinished line, as English exclamations. turbo often writes no full stop, so
    // everyday exclamations (哎呀, 等一下) would drop the line before them and are not listed at all.
    expect(found("我们现在在京都,", "不对不对。")).toBe("unfinished cue");
    expect(found("今天天气很好。", "不对不对。")).toBe("- -");
    expect(found("我们现在在京都,", "哎呀。")).toBe("- -");
    expect(found("我们现在在京都,", "等一下。")).toBe("- -");
  });
});

describe("pauses on whisper's whole-second Chinese times", () => {
  it("never puts a later pause on an earlier gap, so no sentence ends before it starts", () => {
    // As in three sentences of the real-footage test ("我" in clip 0008: in 24.29, out 19.12). The earlier pause takes
    // the gap after the comma; the later one may not then go back to the gap before it.
    const w = (text: string, start: number, end: number): Word => ({ text, start, end });
    const words = [w("别", 17.5, 18), w("吓唬,", 18, 18), w("我", 18.6, 19)];
    const pauses = [{ start: 18.25, end: 18.3 }, { start: 18.4, end: 18.5 }];
    const at = [...assignPauses(words, pauses).entries()].sort((a, b) => a[0] - b[0]);
    for (let k = 1; k < at.length; k++) expect(at[k]![1].start).toBeGreaterThan(at[k - 1]![1].start);
    expect(at.map(([gap]) => gap)).toEqual([1]);
  });
});

// Comparison only. Keep production's other filters (including volunteer credits) unchanged.
describe("subtitle credit alternatives on labelled words", () => {
  type Rule = "current" | "known" | "shape" | "sentence";
  function filter(words: Word[], rule: Rule) {
    if (rule === "current") return dropKnownHallucinations(words);
    return groupSentences(words).flatMap(({ words: line }) => {
      const text = (part: Word[]) => part.map((w) => w.text).join("").replace(/\s/g, "");
      if (!/(?:中文)?字幕[:：]/.test(text(line))) return dropKnownHallucinations(line);
      const name = rule === "known" ? /^(?:CM(?:李宗盛)?|王宏|李宗盛)$/ : /^(?:[A-Z]{2,5})?\p{Script=Han}{2,4}$|^[A-Z]{2,5}$/u;
      const keep: Word[] = [];
      for (let i = 0; i < line.length;) {
        // Accept complete words only. A split credit must reach the end of the sentence.
        const ends = rule === "sentence" ? (i === 0 ? [line.length] : []) : [i + 1, line.length];
        const end = ends.find((j) => {
          const credit = /^(?:中文)?字幕[:：](.+)$/.exec(text(line.slice(i, j)));
          return credit && name.test(credit[1]!);
        });
        if (end) i = end;
        else keep.push(line[i++]!);
      }
      return keep;
    });
  }

  // Each row gives the words to keep before, the credit to remove, and the words to keep after.
  type Row = [string[], string[], string[]?];
  const existing: Row[] = [
    [["今天教大家做中文字幕：第一步打开达芬奇"], []],
    [["这一期的字幕: 我自己打的"], []],
    [["今天教大家做中文字幕：第一步"], []],
    [[], ["中文字幕:CM 李宗盛"]], [[], ["字幕:CM"]], [[], ["中文字幕：王宏"]], [[], ["字幕: 李宗盛"]],
    [["我们到了。"], ["中文字幕:CM 李宗盛"]], [["OK"], ["字幕:CM"]], [["It is 5"], ["字幕:CM"]],
    [["好吃"], ["中文字幕:CM 李宗盛"]], [[], ["中文字幕:CM 李宗盛"], ["好吃"]], [["这个"], ["中文字幕:王宏"]],
    [["芝", "士", "糖"], ["中", "文", "字幕", "志愿", "者", "杨", "栋", "梁"], ["这", "杯"]],
  ];
  const extra: Row[] = [
    [["做", "中文", "字幕", "：", "第一步"], []],
    [["做", "中文", "字幕：", "第一步"], []],
    [["字幕：", "第一步"], []],
    [["今天教大家做", "中文字幕：第一步"], []],
    [["打开", "字幕:", "我自己打的"], []],
    [[], ["中文", "字幕", ":", "王", "宏"]],
    [[], ["字幕：", "李", "宗盛"]],
    [[], ["字幕志愿者 杨栋梁"]],
    [[], ["字幕：陈晓"]],
    [["好的"], ["中文字幕:", "王宏"], ["走吧"]],
  ];

  function counts(rows: Row[], rule: Rule) {
    let lost = 0, leaked = 0;
    for (const [before, credit, after = []] of rows) {
      const words = [...before, ...credit, ...after].map((text, i) => ({ text, start: i, end: i + 0.5 }));
      const kept = filter(words, rule);
      const made = words.slice(before.length, before.length + credit.length);
      if (words.some((w) => !made.includes(w) && !kept.includes(w))) lost++;
      if (made.some((w) => kept.includes(w))) leaked++;
    }
    return [lost, leaked];
  }

  const data = (file: string) => JSON.parse(readFileSync(join(import.meta.dirname, "data", file), "utf8"));
  const real = [parseWhisperWords(tokens), parseWhisperWords(data("zh_minds14_long.whisper-turbo.json")),
    data("talk_ng.whisper-tiny.en.json") as Word[]];
  const expected = {
    current: [[0, 0], [5, 3]],
    known: [[0, 0], [0, 2]],
    shape: [[0, 0], [5, 0]],
    sentence: [[0, 5], [1, 1]],
  };
  for (const rule of Object.keys(expected) as Rule[]) {
    it(rule, () => {
      for (const words of real) expect(filter(words, rule)).toEqual(words);
      expect([counts(existing, rule), counts(extra, rule)]).toEqual(expected[rule]);
    });
  }
});
