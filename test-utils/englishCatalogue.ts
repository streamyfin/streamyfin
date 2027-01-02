import en from "@/translations/en.json";

/**
 * The English text of a key, or `undefined` when `en.json` does not have it. For lists that hold
 * keys: `i18n:check` only reads the keys written inside a `t()` call.
 */
export const englishText = (key: string): string | undefined => {
  const found = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      en,
    );
  return typeof found === "string" ? found : undefined;
};
