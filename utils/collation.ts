import { LanguageResolver } from "@phensley/locale";

/**
 * The tags to ask a collator for, most specific first: `language` with its
 * likely script and region (CLDR's likely subtags), as given, then alone.
 *
 * Hermes takes a collator's language only from the platform's own list of
 * locales: Android keeps an exact entry and otherwise uses the device's
 * language, iOS cuts the tag short until it finds one. Both lists name some
 * languages only with their script (Chinese as zh-Hans-CN and zh-Hant-TW), so
 * zh-CN came out in an English phone's order and zh-TW in pinyin. Hermes has
 * no `Intl.Locale` to add the script.
 */
export const collationLocales = (language: string): string[] => {
  const likely = LanguageResolver.resolve(language);
  return [...new Set([likely.compact(), language, likely.language()])];
};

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
      language ? collationLocales(language) : undefined,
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
