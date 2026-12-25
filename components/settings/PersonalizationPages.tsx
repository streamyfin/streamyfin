/**
 * The pages of the "Personalization" section, drawn from the settings layout.
 * The notifications page stays the plugin's own screen.
 */
import { getUserViewApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { APP_LANGUAGES } from "@/i18n";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import type { SettingKey } from "@/utils/settings/types";
import { SettingsPage } from "./SettingsPage";
import { appLanguageChoices, libraryChoices } from "./sources";

export const HomeSettingsPage = () => <SettingsPage page='home' />;

const LIBRARIES_ROW: ReadonlySet<SettingKey> = new Set(["hiddenLibraries"]);

/** With the app's languages, and the libraries the user can hide. */
export const InterfaceSettingsPage = () => {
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
  });
  const sources = useMemo(
    () => ({
      appLanguages: appLanguageChoices(APP_LANGUAGES, t),
      libraries: libraryChoices(views ?? []),
    }),
    [t, views],
  );
  return (
    <SettingsPage
      page='interface'
      sources={sources}
      // Only while the first read is under way: one that failed must not hold
      // the row through its retries, nor offline.
      loading={isLoading && failureCount === 0 ? LIBRARIES_ROW : undefined}
    />
  );
};

export const DownloadsSettingsPage = () => <SettingsPage page='downloads' />;
