import { REDACTED_PLACEHOLDER } from "@/constants/Privacy";

/** What a rule takes out of a text, and what it writes there. */
export interface RedactionRule {
  /** Global: every match is read. */
  readonly pattern: RegExp;
  readonly replacement: string;
  /**
   * How many characters at the two ends of the match stay, or null to leave
   * this match alone. The whole match goes without it.
   */
  readonly keep?: (
    match: RegExpExecArray,
  ) => { readonly head: number; readonly tail?: number } | null;
}

/** From `start` to just before `end`. */
interface Range {
  readonly start: number;
  readonly end: number;
}

/** A rule's change to a text: `to` is where the replacement now is. */
interface Edit {
  readonly from: Range;
  readonly to: Range;
}

const rangesOf = (text: string, pattern: RegExp): Range[] =>
  [...text.matchAll(pattern)].map(({ 0: match, index }) => ({
    start: index,
    end: index + match.length,
  }));

const applyRule = (
  text: string,
  { pattern, replacement, keep }: RedactionRule,
): { text: string; edits: Edit[] } => {
  const edits: Edit[] = [];
  let result = "";
  let read = 0;
  for (const match of text.matchAll(pattern)) {
    const kept = keep ? keep(match) : { head: 0 };
    if (!kept) continue;
    const from = {
      start: match.index + kept.head,
      end: match.index + match[0].length - (kept.tail ?? 0),
    };
    result += text.slice(read, from.start);
    const start = result.length;
    result += replacement;
    edits.push({ from, to: { start, end: result.length } });
    read = from.end;
  }
  return { text: result + text.slice(read), edits };
};

/**
 * Where the ranges are once the edits are made. One the rule took out whole is
 * gone, and one it took a piece of takes in what was written there.
 */
const moveRanges = (ranges: Range[], edits: Edit[]): Range[] =>
  ranges.flatMap(({ start, end }) => {
    let newStart = start;
    let newEnd = end;
    for (const { from, to } of edits) {
      if (from.start <= start && end <= from.end) return [];
      if (from.end <= start) newStart = start + to.end - from.end;
      else if (from.start < start) newStart = to.start;
      if (from.end <= end) newEnd = end + to.end - from.end;
      else if (from.start < end) newEnd = to.end;
    }
    return [{ start: newStart, end: newEnd }];
  });

/**
 * Applies the rules in order, and takes out what `secrets` finds in the text
 * as it was given.
 *
 * The secrets are found first and written over last. Taken out first, one that
 * is a piece of an address or the name of a parameter hides from the rules
 * what they look for; last, the rules could leave half of it.
 */
export const redactText = (
  text: string,
  rules: readonly RedactionRule[],
  secrets: RegExp | null,
): string => {
  let ranges = secrets ? rangesOf(text, secrets) : [];
  let result = text;
  for (const rule of rules) {
    const applied = applyRule(result, rule);
    result = applied.text;
    ranges = moveRanges(ranges, applied.edits);
  }
  // From the end, so that the ranges before stay where they are.
  for (const { start, end } of ranges.reverse()) {
    result = result.slice(0, start) + REDACTED_PLACEHOLDER + result.slice(end);
  }
  return result;
};
