import { isRestartCue } from "../transcribe/restarts.ts";
import { isFalseStart, normalizeText, tokenSimilarity } from "../transcribe/retakes.ts";

/** A sentence somewhere in the footage. Lists are in shooting order. */
export interface Line {
  clipId: string;
  sentenceId: string;
  text: string;
  /** Position of the sentence in its clip. */
  index: number;
}

export interface LineGroup<T extends Line> {
  /** The take whose wording agrees best with the others. */
  reference: T;
  members: T[];
}

export interface GroupSettings {
  similarity: number;
  window: number;
  minTokensAcrossClips: number;
}

/**
 * Finds sentences that are takes of the same line, within a clip and across clips.
 * Full takes must each resemble every other full take, so similar but different lines do not chain together.
 * An abandoned start joins one group only: the closest line after it that begins the same way, or else before it
 * (the complete take may have been recorded first, for example in an earlier clip).
 * Restart phrases ("sorry, let me start again") are not lines, however often they are said.
 */
export function groupTakes<T extends Line>(all: T[], s: GroupSettings): LineGroup<T>[] {
  const lines = all.filter((l) => !isRestartCue(l.text));
  const tokens = lines.map((l) => normalizeText(l.text));
  const mayMatch = (a: number, b: number) => {
    const [x, y] = [lines[a]!, lines[b]!];
    if (x.clipId === y.clipId) return Math.abs(x.index - y.index) <= s.window;
    return Math.min(tokens[a]!.length, tokens[b]!.length) >= s.minTokensAcrossClips;
  };

  // Abandoned start -> the line it was a start of.
  const startOf = new Map<number, number>();
  lines.forEach((_, i) => {
    const isStartOf = (j: number) => mayMatch(i, j) && isFalseStart(tokens[i]!, tokens[j]!);
    let j = i + 1;
    while (j < lines.length && !isStartOf(j)) j++;
    if (j === lines.length) for (j = i - 1; j >= 0 && !isStartOf(j); j--);
    if (j >= 0) startOf.set(i, j);
  });

  const groups: number[][] = [];
  lines.forEach((_, i) => {
    if (startOf.has(i) || tokens[i]!.length < 2) return;
    const same = (j: number) => tokenSimilarity(tokens[i]!, tokens[j]!) >= s.similarity;
    // Same-clip takes only need one neighbour within the window: take 1 and take 6 of a line are still the same line.
    const group = groups.find((g) => g.some((j) => mayMatch(j, i)) && g.every(same));
    if (group) group.push(i);
    else groups.push([i]);
  });

  const groupOf = new Map(groups.flatMap((g) => g.map((i) => [i, g] as const)));
  for (const i of startOf.keys()) {
    let target = startOf.get(i)!;
    while (startOf.has(target)) target = startOf.get(target)!; // a start of a start; each step is to a longer line
    groupOf.get(target)?.push(i);
  }

  return groups
    .filter((g) => g.length > 1)
    .map((g) => {
      const full = g.filter((i) => !startOf.has(i));
      const agreement = (i: number) => full.reduce((sum, j) => sum + tokenSimilarity(tokens[i]!, tokens[j]!), 0);
      const reference = full.reduce((a, b) => {
        const d = agreement(b) - agreement(a);
        return d > 1e-9 || (Math.abs(d) <= 1e-9 && tokens[b]!.length > tokens[a]!.length) ? b : a;
      });
      return { reference: lines[reference]!, members: [...g].sort((a, b) => a - b).map((i) => lines[i]!) };
    })
    .sort((a, b) => lines.indexOf(a.members[0]!) - lines.indexOf(b.members[0]!));
}
