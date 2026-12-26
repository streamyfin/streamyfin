/** The search of the settings, for the phone's screen and the TV's alike. */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { SETTINGS_SEARCH_DEBOUNCE_MS } from "@/constants/Settings";
import { useRowContext } from "@/hooks/useSettingRow";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { settingRowKey } from "@/utils/settings/layout";
import { platformFamilyOf, resolveRow } from "@/utils/settings/rowModel";
import {
  buildSearchIndex,
  isSearchable,
  type PageResults,
  searchSettings,
} from "@/utils/settings/search";
import type { PageId } from "@/utils/settings/types";

/** What is typed, and what to look for: the same once the typing rests. */
export const useSettingsQuery = () => {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const rest = setTimeout(() => setQuery(text), SETTINGS_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(rest);
  }, [text]);
  return {
    text,
    setText,
    query,
    // The field as it is now counts too: cleared, the results go at once.
    searching: isSearchable(text) && isSearchable(query),
  };
};

/** The rows found, page by page. A row its page would hide now is not one of them. */
export const useSettingsResults = (
  query: string,
  /** Pages the home leaves out for now. */
  hiddenPages?: ReadonlySet<PageId>,
): { readonly results: PageResults[]; readonly count: number } => {
  const { t } = useTranslation();
  const { available: syncPlay } = useSyncPlay();
  // No row hides on the server's version, which only a profile page knows.
  const context = useRowContext({ syncPlay, serverVersion: null });
  const platform = platformFamilyOf(Platform);
  // `t` changes with the language, and the index with it.
  const index = useMemo(() => buildSearchIndex(t, platform), [t, platform]);
  // A TV looks for a query in the language it was typed in: picking another one
  // from the results would take its row away, and the focus with it.
  const [typed, setTyped] = useState({ query, index });
  if (typed.query !== query) setTyped({ query, index });
  const words = Platform.isTV ? typed.index : index;
  const results = useMemo(() => {
    const shown = words.filter(({ row, page }) => {
      const key = settingRowKey(row);
      return (
        !hiddenPages?.has(page) &&
        (key === null || resolveRow(key, context).visible)
      );
    });
    const found = searchSettings(shown, query);
    if (words === index) return found;
    const now = new Map(index.map((entry) => [entry.row, entry]));
    return found.map(({ page, entries }) => ({
      page,
      entries: entries.map((entry) => now.get(entry.row) ?? entry),
    }));
  }, [words, index, context, hiddenPages, query]);
  return {
    results,
    count: results.reduce((sum, { entries }) => sum + entries.length, 0),
  };
};
