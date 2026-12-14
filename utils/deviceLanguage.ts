import { getLocales, type Locale } from "expo-localization";

/**
 * Device languages the app has a catalogue of its own for, by language and
 * script or by language and region. The script is looked up first, so
 * zh-Hans-HK stays Simplified Chinese though Hong Kong writes Traditional.
 * Any other device language gets its bare language's catalogue.
 */
const VARIANT_CATALOGUES: Record<string, string> = {
  "zh-Hans": "zh",
  "zh-Hant": "zh-TW",
  // Android can give the region without the script.
  "zh-TW": "zh-TW",
  "zh-HK": "zh-TW",
  "zh-MO": "zh-TW",
  "pt-BR": "pt-BR",
};

/**
 * The language the app is shown in when the user has picked none: the
 * device's first, in the catalogue that fits its script or region.
 *
 * The language comes from the tag rather than `languageCode`: Android's
 * `Locale.getLanguage` still gives Java's old codes, Hebrew as "iw", which no
 * catalogue is under; the tag says "he". The region is the language's own,
 * not the device's region setting (`regionCode` on iOS).
 */
export const deviceAppLanguage = (
  locale:
    | Pick<Locale, "languageTag" | "languageScriptCode" | "languageRegionCode">
    | undefined = getLocales()[0],
): string => {
  const language = locale?.languageTag.split("-")[0]?.toLowerCase();
  if (!locale || !language) return "en";
  const { languageScriptCode: script, languageRegionCode: region } = locale;
  return (
    (script && VARIANT_CATALOGUES[`${language}-${script}`]) ||
    (region && VARIANT_CATALOGUES[`${language}-${region}`]) ||
    language
  );
};
