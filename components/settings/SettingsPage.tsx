import { Fragment, type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SETTINGS_GROUP_GAP } from "@/constants/Settings";
import { type SettingRowEnv, useRowContext } from "@/hooks/useSettingRow";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import {
  type KeylessRowId,
  type LayoutPage,
  rowsOf,
  SETTINGS_LAYOUT,
  settingRowKey,
} from "@/utils/settings/layout";
import { isInternal, SETTINGS_REGISTRY } from "@/utils/settings/registry";
import { platformFamilyOf, resolveRow } from "@/utils/settings/rowModel";
import type {
  CustomControl,
  PageId,
  PlatformFamily,
} from "@/utils/settings/types";
import type { OptionSources } from "./rows/options";
import { SettingRowView } from "./rows/SettingRowView";
import { SettingsGroup } from "./rows/SettingsGroup";

const PAGES: readonly LayoutPage[] = [
  ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
  SETTINGS_LAYOUT.account,
];

const pageOf = (id: PageId): LayoutPage => {
  const page = PAGES.find((candidate) => candidate.id === id);
  if (!page) throw new Error(`No settings page ${id} in the layout.`);
  return page;
};

/** A row that writes to the Jellyfin profile, shown on this platform. */
const writesToProfile = (page: PageId, platform: PlatformFamily): boolean =>
  rowsOf(page, platform).some((row) => {
    const key = settingRowKey(row);
    if (key === null) return false;
    const entry = SETTINGS_REGISTRY[key];
    return !isInternal(entry) && entry.write === "media";
  });

const customOf = (row: string): CustomControl | null => {
  const key = settingRowKey(row as never);
  if (key === null) return null;
  const entry = SETTINGS_REGISTRY[key];
  return !isInternal(entry) && entry.control.kind === "custom"
    ? entry.control.component
    : null;
};

const NO_PROFILE_WRITER: SettingRowEnv["updateMediaSettings"] = () => {
  throw new Error("This settings page has no Jellyfin profile writer.");
};

/**
 * A settings page of the phone, drawn from the layout: its groups in order,
 * each with the rows this platform shows, the space between two groups the
 * same everywhere. A group whose rows all hide is left out.
 *
 * The page knows once what each row needs (SyncPlay, the server), and hands
 * over what only it can build: the choices of a source, and the pieces drawn
 * by hand, rows without a setting included. It refuses to draw a row it was
 * not given, rather than lose it in silence.
 */
export const SettingsPage = ({
  page,
  sources,
  pieces,
}: {
  readonly page: PageId;
  readonly sources?: OptionSources;
  readonly pieces?: Partial<Record<KeylessRowId | CustomControl, ReactNode>>;
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { available: syncPlay } = useSyncPlay();
  const platform = platformFamilyOf(Platform);
  const env: SettingRowEnv = useMemo(
    () => ({
      syncPlay,
      serverVersion: null,
      updateMediaSettings: NO_PROFILE_WRITER,
    }),
    [syncPlay],
  );
  const context = useRowContext(env);

  // The six profile settings go to the server through one writer per page,
  // useMediaPreferences, which this page does not mount yet.
  if (writesToProfile(page, platform)) {
    throw new Error(
      `The ${page} page writes to the Jellyfin profile: give it the page's one useMediaPreferences writer first.`,
    );
  }

  const shown = new Set(rowsOf(page, platform));
  const groups = pageOf(page)
    .groups.map((group) => ({
      group,
      rows: group.rows.filter((row) => {
        if (!shown.has(row)) return false;
        const key = settingRowKey(row);
        return key === null || resolveRow(key, context).visible;
      }),
    }))
    .filter(({ rows }) => rows.length > 0);

  const pieceOf = (name: KeylessRowId | CustomControl): ReactNode => {
    const piece = pieces?.[name];
    if (piece === undefined) {
      throw new Error(
        `The ${page} page does not give its "${name}" row: pass it in its pieces.`,
      );
    }
    return piece;
  };

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left + 16,
        paddingRight: insets.right + 16,
        paddingBottom: insets.bottom + 16,
        paddingTop: Platform.OS === "android" ? 10 : 0,
        gap: SETTINGS_GROUP_GAP,
      }}
    >
      {groups.map(({ group, rows }) => (
        <SettingsGroup
          key={group.id}
          id={group.id}
          title={group.titleKey ? t(group.titleKey) : group.name}
          footer={group.descriptionKey ? t(group.descriptionKey) : undefined}
        >
          {rows.map((row) => {
            const key = settingRowKey(row);
            const custom = customOf(row);
            if (key === null || custom !== null) {
              return (
                <Fragment key={row}>
                  {pieceOf(custom ?? (row as KeylessRowId))}
                </Fragment>
              );
            }
            return (
              <SettingRowView
                key={row}
                settingKey={key}
                env={env}
                sources={sources}
              />
            );
          })}
        </SettingsGroup>
      ))}
    </ScrollView>
  );
};
