import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { sortTexts } from "@/utils/collation";

/**
 * Sorts shown names in the app's language, one function per language: meant
 * for React Query's `select`, so the cache keeps what the server sent. Sorted
 * in a `queryFn`, names keep the order of the language they were fetched in,
 * and the persisted cache outlives a language change: offline, nothing
 * refetches it.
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
