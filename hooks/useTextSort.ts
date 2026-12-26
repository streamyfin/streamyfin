import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { sortTexts } from "@/utils/collation";

/**
 * Sorts shown names in the app's language, one function per language. Call it
 * on what a query returned, not in its `queryFn`: sorted there, names keep the
 * order of the language they were fetched in, and after a language change
 * nothing refetches them offline.
 */
export const useTextSort = () => {
  const { i18n } = useTranslation();
  const { language } = i18n;
  return useCallback(
    (values: readonly string[] | null | undefined) =>
      sortTexts(values, language),
    [language],
  );
};
