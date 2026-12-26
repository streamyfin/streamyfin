/**
 * The app's languages both platforms list only with their script, by the tag
 * the app gives them.
 */
const TAGS_WITH_SCRIPT: Record<string, string> = {
  // What a device in Simplified Chinese gives, see `deviceAppLanguage`.
  zh: "zh-Hans-CN",
  "zh-CN": "zh-Hans-CN",
  "zh-TW": "zh-Hant-TW",
};

/**
 * The tags to ask a collator for, most specific first.
 *
 * Hermes takes a collator's language only from the platform's own list of
 * locales: Android keeps an exact entry and otherwise uses the device's
 * language, iOS cuts the tag short until it finds one. Both list Chinese only
 * with its script, so zh-CN came out in an English phone's order and zh-TW in
 * pinyin. Hermes has no `Intl.Locale` to add the script.
 */
export const collationLocales = (language: string): string[] => {
  const withScript = TAGS_WITH_SCRIPT[language];
  return withScript ? [withScript, language] : [language];
};

const createCollator = (language: string | undefined): Intl.Collator => {
  const options = { numeric: true };
  if (!language) return new Intl.Collator(undefined, options);
  try {
    return new Intl.Collator(collationLocales(language), options);
  } catch {
    // Not a valid tag, "pt_BR" for one: the plugin can send any string, and
    // the lists are sorted while they render. The device's order, then.
    return new Intl.Collator(undefined, options);
  }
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
    collator = createCollator(language);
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
