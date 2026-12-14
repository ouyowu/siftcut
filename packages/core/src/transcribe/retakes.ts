/**
 * NG / retake detection on transcribed sentences. Creators usually restart a
 * line until they get it right, so for a run of near-identical lines we keep
 * the LAST complete take and mark the earlier ones as NG.
 */

/** Lowercase words without punctuation. Chinese and Japanese have no spaces, so each character is a token. */
export const normalizeText = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " $& ")
    .split(/\s+/)
    .filter(Boolean);

/** Token-level Levenshtein similarity in [0, 1]. */
export function tokenSimilarity(a: readonly string[], b: readonly string[]): number {
  if (!a.length && !b.length) return 1;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prevDiag = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prevDiag + (a[i - 1] === b[j - 1] ? 0 : 1));
      prevDiag = tmp;
    }
  }
  return 1 - dp[b.length]! / Math.max(a.length, b.length);
}

/**
 * The same, on letters with the spaces taken out: kinder to a word whisper heard as two ("workflow" → "fogr flow")
 * or as a similar word ("description" → "distraction").
 */
export function charSimilarity(a: string[], b: string[]): number {
  return tokenSimilarity([...a.join("")], [...b.join("")]);
}

/** True when `a` is (approximately) an abandoned start of `b`. */
export function isFalseStart(a: string[], b: string[]): boolean {
  if (a.length < 2 || a.length >= b.length) return false;
  return tokenSimilarity(a, b.slice(0, a.length)) >= 0.8;
}

export interface RetakeInput {
  id: string;
  text: string;
}

export interface RetakeVerdict {
  id: string;
  ng: boolean;
  retakeOf: string | null; // id of the take that replaces this one
  reason: string | null;
  similarity: number | null;
}

/**
 * Compare each sentence with the next few (window) and mark earlier takes as NG.
 * `threshold` is the similarity at which two lines count as the same line.
 */
export function detectRetakes(sentences: RetakeInput[], opts: { window?: number; threshold?: number } = {}): RetakeVerdict[] {
  const window = opts.window ?? 3;
  const threshold = opts.threshold ?? 0.8;
  const toks = sentences.map((s) => normalizeText(s.text));
  const out: RetakeVerdict[] = sentences.map((s) => ({ id: s.id, ng: false, retakeOf: null, reason: null, similarity: null }));
  for (let i = 0; i < sentences.length; i++) {
    for (let j = i + 1; j <= Math.min(sentences.length - 1, i + window); j++) {
      const a = toks[i]!;
      const b = toks[j]!;
      if (a.length < 2) break;
      // A shorter line matching the start of a later one is an abandoned take, checked first
      // so "set up the" -> "set up the camera" is reported as a false start, not a repeat.
      if (isFalseStart(a, b)) {
        out[i] = { id: sentences[i]!.id, ng: true, retakeOf: sentences[j]!.id, reason: "false_start", similarity: round2(tokenSimilarity(a, b.slice(0, a.length))) };
        break;
      }
      const sim = tokenSimilarity(a, b);
      if (sim >= threshold) {
        out[i] = { id: sentences[i]!.id, ng: true, retakeOf: sentences[j]!.id, reason: "repeated_line", similarity: round2(sim) };
        break;
      }
    }
  }
  // Resolve chains (take1 -> take2 -> take3) so every NG points at the surviving take.
  const byId = new Map(out.map((v) => [v.id, v]));
  for (const v of out) {
    let target = v.retakeOf;
    const seen = new Set<string>();
    while (target && byId.get(target)?.ng && !seen.has(target)) {
      seen.add(target);
      target = byId.get(target)!.retakeOf;
    }
    v.retakeOf = target;
  }
  return out;
}

const round2 = (x: number) => Math.round(x * 100) / 100;
