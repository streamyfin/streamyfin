/**
 * Hermes looks a collator's language up in the platform's list and, without
 * an exact entry, cuts the tag short. iOS lists Traditional Chinese only as
 * zh-Hant-TW, so zh-TW became zh and sorted by pinyin, Simplified Chinese's
 * order, instead of by strokes. Android finds zh-TW itself; the full tag
 * suits both.
 */
const COLLATION_LOCALES: Record<string, string> = { "zh-TW": "zh-Hant-TW" };

const collators = new Map<string | undefined, Intl.Collator>();

/**
 * Orders text the way `language` reads it, through the platform's own
 * collation (Apple's on iOS, ICU on Android): pinyin in Simplified Chinese,
 * strokes in Traditional, å after z in Swedish. Numbers go by value, so
 * "Part 2" comes before "Part 10".
 *
 * One collator per language, kept: `localeCompare` builds a new one on every
 * call, and in the device's language rather than the app's.
 */
export const textCollator = (language: string | undefined): Intl.Collator => {
  let collator = collators.get(language);
  if (!collator) {
    collator = new Intl.Collator(
      language ? (COLLATION_LOCALES[language] ?? language) : undefined,
      { numeric: true },
    );
    collators.set(language, collator);
  }
  return collator;
};

/** `values` in `language`'s order, for a list of names such as genres. */
export const sortTexts = (
  values: readonly string[] | null | undefined,
  language: string | undefined,
): string[] => {
  const collator = textCollator(language);
  return [...(values ?? [])].sort((a, b) => collator.compare(a, b));
};
