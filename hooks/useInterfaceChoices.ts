import { getUserViewApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import type { OptionSources } from "@/components/settings/rows/options";
import {
  appLanguageChoices,
  libraryChoices,
  tabBarLibraryChoices,
} from "@/components/settings/sources";
import { UNANSWERED_READ_RETRY_MS } from "@/constants/Query";
import { APP_LANGUAGES } from "@/i18n";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import type { SettingKey } from "@/utils/settings/types";

const LIBRARIES_ROW: ReadonlySet<SettingKey> = new Set([
  "hiddenLibraries",
  "tabBarLibrary",
]);

/**
 * What the interface page picks from, on the phone and on TV: the app's
 * languages, and the libraries the user can hide.
 */
export const useInterfaceChoices = (): {
  readonly sources: OptionSources;
  /** The rows that wait on the server. */
  readonly loading?: ReadonlySet<SettingKey>;
} => {
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const {
    data: views,
    isLoading,
    failureCount,
  } = useQuery({
    queryKey: ["user-views", user?.Id],
    queryFn: async () =>
      (await getUserViewApi(api!).getUserViews({ userId: user?.Id })).data
        .Items ?? [],
    // On sign out the query would run with no api and throw inside the SDK.
    enabled: !!api && !!user?.Id,
    // The TV's row says it waits for the server: it keeps asking, so that the
    // row opens once the server is back, with the page still open.
    refetchInterval: ({ state }) =>
      Platform.isTV && state.status === "error" && !state.data
        ? UNANSWERED_READ_RETRY_MS
        : false,
  });
  const sources = useMemo(
    () => ({
      appLanguages: appLanguageChoices(APP_LANGUAGES, t),
      libraries: libraryChoices(views ?? []),
      tabBarLibraries: tabBarLibraryChoices(views ?? [], t),
    }),
    [t, views],
  );
  // On the phone only while the first read is under way: one that failed must
  // not hold the row through its retries, nor offline. A TV opens the choices on
  // a page of their own, which keeps those it opened with: before the server's
  // answer, a failed read included, it would stay empty, with nothing to take
  // the focus.
  const waits = Platform.isTV ? !views : isLoading && failureCount === 0;
  return { sources, loading: waits ? LIBRARIES_ROW : undefined };
};
