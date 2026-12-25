import { useIsFocused } from "expo-router";
import type { TFunction } from "i18next";
import { useAtomValue } from "jotai";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import { useMediaPreferences } from "@/hooks/useMediaPreferences";
import { useRowContext } from "@/hooks/useSettingRow";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { userAtom } from "@/utils/atoms/api";
import {
  KEYLESS_ROWS,
  type KeylessRowId,
  type LayoutPage,
  type LayoutRow,
  pagesFor,
  SETTINGS_LAYOUT,
  settingRowKey,
} from "@/utils/settings/layout";
import { shownGroups } from "@/utils/settings/pages";
import {
  TV_SETTINGS_SEARCH_ROUTE,
  tvSettingsPageRoute,
} from "@/utils/settings/routes";
import {
  platformFamilyOf,
  type RowContext,
  resolveRow,
} from "@/utils/settings/rowModel";
import { armPressedOpener } from "@/utils/tvModalOpener";
import { TVGroupHeader } from "./rows/TVGroupHeader";
import { TVLinkRow } from "./rows/TVLinkRow";
import { TVResetAllRow } from "./TVResetRows";
import { TVSettingsSplit } from "./TVSettingsPanel";
import { useTVRowsList } from "./useTVRowsList";

const rowTitleKey = (row: LayoutRow, context: RowContext): string => {
  const key = settingRowKey(row);
  return key === null
    ? KEYLESS_ROWS[row as KeylessRowId].titleKey
    : resolveRow(key, context).titleKey;
};

/** What a page holds, one line each: its groups by name, the rows of a group without one. */
const contentsOf = (
  page: LayoutPage,
  context: RowContext,
  t: TFunction,
): string => {
  const names = shownGroups(page.id, context).flatMap(({ group, rows }) => {
    const name = group.name ?? (group.titleKey && t(group.titleKey));
    return name ? [name] : rows.map((row) => t(rowTitleKey(row, context)));
  });
  return [...new Set(names)].join("\n");
};

/**
 * Applies the Jellyfin profile as it mounts: a language changed on the phone
 * holds on the TV without opening the page of the languages.
 */
const ProfileReader = () => {
  useMediaPreferences();
  return null;
};

/**
 * The root of the TV's Settings tab: the account under the user's name, then
 * the pages of the layout by section. The panel lists what the page under the
 * focus holds. No row asks for the focus as it mounts: a tab root leaves it on
 * the tab bar (docs/conventions/tv.md).
 */
export const TVSettingsHome = () => {
  const { t } = useTranslation();
  const router = useRouter();
  const user = useAtomValue(userAtom);
  const { available: syncPlay } = useSyncPlay();
  const rowsList = useTVRowsList();
  // The native tabs mount this root at launch and keep it: only the focus says
  // the tab was opened.
  const isFocused = useIsFocused();
  // The server's version changes the choices of a row, never which rows show.
  const context = useRowContext({ syncPlay, serverVersion: null });
  const shown = new Set(
    pagesFor(platformFamilyOf(Platform)).map((page) => page.id),
  );

  const link = (page: LayoutPage, value?: string) => {
    const title = t(page.titleKey);
    return (
      <TVLinkRow
        key={page.id}
        id={`page-${page.id}`}
        title={title}
        value={value}
        panel={{ title, description: contentsOf(page, context, t) }}
        onPress={() => {
          armPressedOpener();
          router.push(tvSettingsPageRoute(page.id));
        }}
      />
    );
  };

  return (
    <TVSettingsSplit initial={{ title: t("home.settings.settings_title") }}>
      {isFocused && <ProfileReader />}
      <ScrollView {...rowsList}>
        {link(SETTINGS_LAYOUT.account, user?.Name ?? undefined)}
        {/* Under the account, where the phone has its field. */}
        <TVLinkRow
          id='search'
          title={t("tabs.search")}
          panel={{ title: t("tabs.search") }}
          onPress={() => {
            armPressedOpener();
            router.push(TV_SETTINGS_SEARCH_ROUTE);
          }}
        />
        {SETTINGS_LAYOUT.sections.map((section) => {
          const pages = section.pages.filter((page) => shown.has(page.id));
          if (pages.length === 0) return null;
          return (
            <Fragment key={section.id}>
              <TVGroupHeader text={t(section.titleKey)} />
              {pages.map((page) => link(page))}
            </Fragment>
          );
        })}
        {/* Under Advanced, the last section: it is no page. */}
        <TVResetAllRow />
      </ScrollView>
    </TVSettingsSplit>
  );
};
