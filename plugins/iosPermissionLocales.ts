import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What iOS shows in its permission alerts, by the Info.plist key that holds the English text. */
export const PERMISSION_TEXT_KEYS = {
  NSCameraUsageDescription: "permissions.camera",
  NSLocalNetworkUsageDescription: "permissions.local_network",
  NSLocationWhenInUseUsageDescription: "permissions.location",
} as const;

/** Catalogues whose iOS language is not the first part of their file name. */
const IOS_LANGUAGES: Record<string, string | null> = {
  "no-NO": "nb",
  "pt-BR": "pt-BR",
  "pt-PT": "pt-PT",
  "zh-CN": "zh-Hans",
  "zh-TW": "zh-Hant",
  // React Native mirrors every screen once iOS runs the app in a right to left language, which it
  // does as soon as the app declares one. These two keep the English alerts until the screens are
  // ready for it.
  "ar-SA": null,
  "he-IL": null,
  // Not a language iOS can be set to.
  "tlh-AA": null,
};

const TRANSLATIONS = join(__dirname, "../translations");

const readCatalogues = (): Record<string, unknown> =>
  Object.fromEntries(
    readdirSync(TRANSLATIONS)
      .filter((file) => file.endsWith(".json"))
      .map((file) => [
        file.replace(".json", ""),
        JSON.parse(readFileSync(join(TRANSLATIONS, file), "utf8")),
      ]),
  );

const textOf = (catalogue: unknown, key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalogue,
    );

/**
 * The `locales` of the Expo config: the permission texts of every catalogue that has them all. A
 * language without them is left out, so iOS falls back to English as a whole. Under `ios`, or
 * Android would get them as string resources.
 */
export const iosPermissionLocales = (
  catalogues: Record<string, unknown> = readCatalogues(),
): Record<string, { ios: Record<string, string> }> => {
  const locales: Record<string, { ios: Record<string, string> }> = {};
  for (const [name, catalogue] of Object.entries(catalogues)) {
    const language =
      name in IOS_LANGUAGES ? IOS_LANGUAGES[name] : name.split("-")[0];
    if (!language) continue;
    const texts = Object.entries(PERMISSION_TEXT_KEYS).map(
      ([plistKey, key]) => [plistKey, textOf(catalogue, key)] as const,
    );
    if (!texts.every(([, text]) => typeof text === "string" && text)) continue;
    locales[language] = {
      ios: Object.fromEntries(texts) as Record<string, string>,
    };
  }
  return locales;
};
