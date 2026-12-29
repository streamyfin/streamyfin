import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useActionSheet } from "@/hooks/useActionSheet";
import { useSettings } from "@/utils/atoms/settings";
import { toTabBarLibrary } from "@/utils/library/tabBarLibrary";

/**
 * The sheet a long press on a library opens: gives it the tab bar's place for
 * a library, or takes it back. Undefined while an administrator holds that
 * place: neither would do anything. Spec: hooks/useTabBarLibrarySheet.test.tsx.
 */
export const useTabBarLibrarySheet = (library: BaseItemDto) => {
  const { t } = useTranslation();
  const { showActionSheetWithOptions } = useActionSheet();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const isShown = !!library.Id && settings?.tabBarLibrary?.Id === library.Id;

  const showSheet = useCallback(() => {
    showActionSheetWithOptions(
      {
        title: library.Name ?? undefined,
        options: [
          isShown
            ? t("library.options.remove_from_tab_bar")
            : t("library.options.show_in_tab_bar"),
          t("common.cancel"),
        ],
        cancelButtonIndex: 1,
      },
      (selected) => {
        if (selected !== 0) return;
        updateSettings({
          tabBarLibrary: isShown ? null : toTabBarLibrary(library),
        });
      },
    );
  }, [showActionSheetWithOptions, updateSettings, isShown, library, t]);

  return pluginSettings?.tabBarLibrary?.locked ? undefined : showSheet;
};
