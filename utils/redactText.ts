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

const rangesOf = (text: string, secrets: RegExp): Range[] =>
  [...text.matchAll(secrets)].map(({ 1: secret, index }) => ({
    start: index,
    end: index + secret.length,
  }));

/** Ranges in order of their start, those that share a character made one. */
const mergeRanges = (ranges: Range[]): Range[] => {
  const merged: Range[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start < last.end) {
      const end = Math.max(last.end, range.end);
      merged[merged.length - 1] = { start: last.start, end };
    } else merged.push(range);
  }
  return merged;
};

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
 *
 * Both lists are in order and neither overlaps itself, so each is read once: a
 * line can repeat a value thousands of times.
 */
const moveRanges = (ranges: Range[], edits: Edit[]): Range[] => {
  const moved: Range[] = [];
  let next = 0;
  let shift = 0;
  const passEditsUpTo = (position: number): Edit | undefined => {
    while (next < edits.length && edits[next].from.end <= position) {
      shift = edits[next].to.end - edits[next].from.end;
      next++;
    }
    return edits[next];
  };
  for (const { start, end } of ranges) {
    const first = passEditsUpTo(start);
    if (first && first.from.start <= start && end <= first.from.end) continue;
    const newStart =
      first && first.from.start < start ? first.to.start : start + shift;
    const last = passEditsUpTo(end);
    const newEnd = last && last.from.start < end ? last.to.end : end + shift;
    moved.push({ start: newStart, end: newEnd });
  }
  return mergeRanges(moved);
};

/**
 * Applies the rules in order, and takes out what `secrets` finds in the text
 * as it was given.
 *
 * The secrets are found first and written over last. Taken out first, one that
 * is a piece of an address or the name of a parameter hides from the rules
 * what they look for; last, the rules could leave half of it.
 *
 * `secrets` captures each one in a lookahead, so that one that starts inside
 * another is found too.
 */
export const redactText = (
  text: string,
  rules: readonly RedactionRule[],
  secrets: RegExp | null,
): string => {
  let ranges = secrets ? mergeRanges(rangesOf(text, secrets)) : [];
  let result = text;
  for (const rule of rules) {
    const applied = applyRule(result, rule);
    result = applied.text;
    ranges = moveRanges(ranges, applied.edits);
  }
  let redacted = "";
  let read = 0;
  for (const { start, end } of ranges) {
    redacted += result.slice(read, start) + REDACTED_PLACEHOLDER;
    read = end;
  }
  return redacted + result.slice(read);
};
