import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { useState } from "react";
import {
  effectiveSettingsAtom,
  pluginSettlingAtom,
} from "@/utils/atoms/settings";
import { showsWatchlists } from "@/utils/tvTabs";

// Only the two settings that build the tab set: a plugin refresh touching any
// other setting must not knock the tab bar into a re-render.
const watchlistsShownAtom = selectAtom(effectiveSettingsAtom, showsWatchlists);

/**
 * Whether the Watchlists tab shows. From an account's sign-in on another server
 * to the answer of its plugin, it stays as it was: a tab that goes and comes
 * back takes the app down on Apple TV.
 */
export const useWatchlistsShown = (): boolean => {
  const shown = useAtomValue(watchlistsShownAtom);
  const settling = useAtomValue(pluginSettlingAtom);
  const [settled, setSettled] = useState(shown);
  if (!settling && settled !== shown) setSettled(shown);
  return settling ? settled : shown;
};
