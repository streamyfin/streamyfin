/** The TV's pages of the "Advanced" section that hand their page something. */
import { useQueryClient } from "@tanstack/react-query";
import { Paths } from "expo-file-system";
import { useAtomValue, useSetAtom } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import { cacheVersionAtom } from "@/providers/JellyfinProvider";
import { clearAllCache } from "@/utils/clearAllCache";
import { TV_LOGS_ROUTE } from "@/utils/settings/routes";
import { armPressedOpener } from "@/utils/tvModalOpener";
import { getVersionInfo } from "@/utils/version";
import type { TVRowPlacement } from "./rows/settingRowProps";
import { TVActionRow } from "./rows/TVActionRow";
import { TVInfoRow } from "./rows/TVInfoRow";
import { TVLinkRow } from "./rows/TVLinkRow";
import { TVSettingsPage } from "./TVSettingsPage";
import { useTVConfirm } from "./useTVConfirm";

/** Null where the system does not say. */
const readDiskSpace = () => {
  try {
    const total = Paths.totalDiskSpace;
    return { total, used: total - Paths.availableDiskSpace };
  } catch {
    return null;
  }
};

const StorageUsage = (placement: TVRowPlacement) => {
  const { t } = useTranslation();
  // Read again after each clear: the page stays open under the question.
  const cacheVersion = useAtomValue(cacheVersionAtom);
  // biome-ignore lint/correctness/useExhaustiveDependencies(cacheVersion): a new cacheVersion reads the disk again
  const space = useMemo(readDiskSpace, [cacheVersion]);
  return (
    <TVInfoRow
      {...placement}
      id='storage-usage'
      title={t("home.settings.storage.storage_title")}
      value={
        space
          ? t("home.settings.storage.size_used", {
              used: space.used.bytesToReadable(),
              total: space.total.bytesToReadable(),
            })
          : ""
      }
    />
  );
};

const ClearCache = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const setCacheVersion = useSetAtom(cacheVersionAtom);
  const confirm = useTVConfirm();
  const title = t("home.settings.storage.clear_all_cache");

  const clear = async () => {
    try {
      await clearAllCache(queryClient);
    } catch (error) {
      console.error("Failed to clear cache:", error);
      Alert.alert(
        t("home.settings.toasts.error_deleting_files"),
        t("home.settings.storage.clear_all_cache_error_desc"),
      );
    } finally {
      // Mounts the home again, which still draws what was cleared, and has the
      // storage row read the disk again: a clear that failed may have freed some.
      setCacheVersion((version) => version + 1);
    }
  };

  return (
    <TVActionRow
      id='clear-cache'
      title={title}
      panel={{ title, about }}
      preferred={preferred}
      onPress={() =>
        confirm({
          title: t("home.settings.storage.clear_all_cache_confirm"),
          sentences: () => [
            t("home.settings.storage.clear_all_cache_confirm_desc"),
          ],
          confirmLabel: t("common.ok"),
          place: t("home.settings.search.place", {
            page: t("home.settings.settings_title"),
            group: t("home.settings.pages.storage"),
          }),
          onConfirm: clear,
        })
      }
    />
  );
};

const STORAGE_PIECES = {
  "storage-usage": StorageUsage,
  "clear-cache": ClearCache,
};

export const StorageTVPage = () => (
  <TVSettingsPage page='storage' pieces={STORAGE_PIECES} />
);

const LogsLink = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const router = useRouter();
  const title = t("home.settings.logs.logs_title");
  return (
    <TVLinkRow
      id='logs'
      title={title}
      panel={{ title, about }}
      preferred={preferred}
      onPress={() => {
        armPressedOpener();
        router.push(TV_LOGS_ROUTE);
      }}
    />
  );
};

const LOGS_PIECES = { logs: LogsLink };

export const LogsTVPage = () => (
  <TVSettingsPage page='logs' pieces={LOGS_PIECES} />
);

const AppVersion = (placement: TVRowPlacement) => {
  const { t } = useTranslation();
  return (
    <TVInfoRow
      {...placement}
      id='app-version'
      title={t("home.settings.user_info.app_version")}
      value={getVersionInfo().display}
    />
  );
};

const ABOUT_PIECES = { "app-version": AppVersion };

export const AboutTVPage = () => (
  <TVSettingsPage page='about' pieces={ABOUT_PIECES} />
);
