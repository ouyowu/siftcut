import { normalizeText } from "./retakes.ts";
import { FINISHED } from "./whisper.ts";

/**
 * What speakers say when they start a line over, as matched on `normalizeText` (lowercase, no punctuation or
 * apostrophes). Left out because they are often content: "try again" (an instruction), "let me say that again"
 * (emphasis). "Wait" and "one more time" can be content too, so they only count as a whole sentence.
 */
const CUE = [
  "(?:im )?(?:so )?sorry(?: about that)?",
  "oops|whoops|my bad",
  "(?:wait|hold on)(?: (?:a|one) (?:second|sec|minute|moment))?",
  "(?:let me|lets|ill) (?:just )?(?:(?:start|try|do|go)(?: (?:that|this|it))?(?: over)? (?:again|one more time)|start(?: (?:that|this|it))? over|redo (?:that|this|it))",
  "one more time",
  "take (?:two|three|four|five|six|seven|eight|nine|ten|[2-9]|[1-9][0-9])",
  "(?:(?:lets )?(?:take it )?from the top)|(?:let me|lets|ill) (?:just )?(?:rephrase|reword) (?:that|this|it)(?: (?:better|differently|properly))?",
  "lets go again|(?:lets|let me) (?:try|do) (?:that|this|it) (?:one more time|again)",
  // Chinese, as normalizeText spells it: one character per word. 重来, 再来一遍, 重新说一遍, 我重说, 说错了.
  "(?:我 )?(?:重 来|重 说|重 新 (?:来|说|讲))(?: 一 (?:遍|次|下))?|再 来 一 (?:遍|次)|(?:我 )?说 错 了",
].join("|");
/**
 * What people blurt when they flub a line, but also say as content ("Damn." at a view, "Again." for emphasis). They
 * count only right after an unfinished line, where they can only mean the speaker is starting over.
 */
const SOFT = "ugh+|argh+|ah man|oh man|oh no|oh god|oh my god|dammit|damn it|damn|shoot|crap|shit|fuck|fudge|nope|no no(?: no)*|again|hang on|hmm+|god|不 对(?: 不 对)*";
/**
 * Shooting commands, said on purpose to mark the line just said (docs/shooting.md). Short and plain, so they only
 * count as a whole sentence: "keep this in mind" and "cut the onions" stay content.
 */
const CUT = "(?:cut|redo)(?: (?:that|this|it))?(?: one)?|scratch that|bad take";
const KEEP = "keep(?: (?:that|this|it)(?: one)?)?|(?:thats )?(?:a )?keeper";
const AROUND = "um|umm|uh|uhh|er|ah|oh|ok|okay|so|no|well|actually|alright|嗯|呃|啊|哎|哦|好";
const ANY = `${CUE}|${CUT}|${KEEP}`;
const COMMAND_SENTENCE = new RegExp(`^(?:(?:${AROUND}) )*(?:${ANY})(?: (?:${ANY}|${SOFT}|${AROUND}))*$`);
const SOFT_SENTENCE = new RegExp(`^(?:(?:${AROUND}) )*(?:${SOFT})(?: (?:${SOFT}|${AROUND}))*$`);
const HAS_CUT = new RegExp(`(?:^| )(?:${CUT})(?: |$)`);
const HAS_KEEP = new RegExp(`(?:^| )(?:${KEEP})(?: |$)`);

/**
 * What a sentence that says nothing but a restart phrase or a shooting command does to the line before it:
 * "cut" drops it, "keep" makes it the take to use, "restart" drops it only if it is unfinished. Null for any other
 * sentence. A sentence with both a cut and a keep command is ambiguous and only a restart.
 */
export function commandOf(text: string): "restart" | "cut" | "keep" | "soft" | null {
  const words = normalizeText(text).join(" ");
  if (SOFT_SENTENCE.test(words)) return "soft";
  if (!COMMAND_SENTENCE.test(words)) return null;
  const [cut, keep] = [HAS_CUT.test(words), HAS_KEEP.test(words)];
  return cut === keep ? "restart" : cut ? "cut" : "keep";
}

/**
 * True when a sentence says nothing but that the speaker is starting over or marking a take ("Oh, sorry, let me
 * start again."). Not for exclamations such as "Ugh.", which only count after an unfinished line (findRestarts).
 */
export const isRestartCue = (text: string) => ((c) => c !== null && c !== "soft")(commandOf(text));

/** "..." means trailing off, not the end of a sentence. */
const isFinished = (text: string) => FINISHED.test(text) && !/(?:\.\.|…)["')\]]*$/.test(text);

export interface Restart {
  /** cue: the restart phrase or command itself; unfinished: a line it abandons; cut: a line a "cut that" drops. */
  kind: "cue" | "unfinished" | "cut";
  /** The text of the restart phrase. */
  cue: string;
}

/** The line right before sentence i: the last sentence that is not filler, and the parts of it a pause split off. */
function lineBefore(sentences: ReadonlyArray<{ id: string; text: string }>, i: number, isFiller: (text: string) => boolean, taken: (id: string) => boolean, unfinishedOnly: boolean): string[] {
  let j = i - 1;
  while (j >= 0 && isFiller(sentences[j]!.text)) j--;
  if (j < 0 || taken(sentences[j]!.id) || isRestartCue(sentences[j]!.text) || (unfinishedOnly && isFinished(sentences[j]!.text))) return [];
  const ids: string[] = [];
  do ids.push(sentences[j]!.id);
  while (--j >= 0 && !taken(sentences[j]!.id) && /[\p{L}\p{N}]$/u.test(sentences[j]!.text));
  return ids;
}

/**
 * Finds restart phrases and shooting commands in one clip's sentences, and the line before each that they drop:
 * an unfinished one before a restart phrase, any line before "cut that". A pause can split that line into several
 * sentences, so it reaches back over those that end without any punctuation. Only the last one may end with a
 * comma: small models also end complete lines with one. Returns sentence id → why.
 */
export function findRestarts(sentences: ReadonlyArray<{ id: string; text: string }>, isFiller: (text: string) => boolean = () => false): Map<string, Restart> {
  const out = new Map<string, Restart>();
  sentences.forEach((s, i) => {
    const command = commandOf(s.text);
    if (!command) return;
    const before = command === "keep" ? [] : lineBefore(sentences, i, isFiller, (x) => out.has(x), command !== "cut");
    // "Ugh" after an unfinished line or after another restart phrase; otherwise it is content.
    const previous = sentences.slice(0, i).filter((x) => !isFiller(x.text)).at(-1);
    if (command === "soft" && !before.length && out.get(previous?.id ?? "")?.kind !== "cue") return;
    out.set(s.id, { kind: "cue", cue: s.text });
    for (const id of before) out.set(id, { kind: command === "cut" ? "cut" : "unfinished", cue: s.text });
  });
  return out;
}

/** Lines marked to keep with "keep that" (or "keeper"): sentence id → the command. */
export function findKeeps(sentences: ReadonlyArray<{ id: string; text: string }>, isFiller: (text: string) => boolean = () => false): Map<string, string> {
  const out = new Map<string, string>();
  sentences.forEach((s, i) => {
    if (commandOf(s.text) === "keep") for (const id of lineBefore(sentences, i, isFiller, (x) => out.has(x), false)) out.set(id, s.text);
  });
  return out;
}
