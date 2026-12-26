import { type ComponentType, Fragment, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView } from "react-native";
import { FoundRowsContext } from "@/components/settings/foundRows";
import type { OptionSources } from "@/components/settings/rows/options";
import { cultureChoices } from "@/components/settings/sources";
import { useMediaPreferences } from "@/hooks/useMediaPreferences";
import type { ResetWriters } from "@/hooks/useResetSettings";
import { type SettingRowEnv, useRowContext } from "@/hooks/useSettingRow";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import {
  type KeylessRowId,
  rowsOf,
  settingRowKey,
} from "@/utils/settings/layout";
import { pageOf, shownGroups, writesToProfile } from "@/utils/settings/pages";
import { isResettable } from "@/utils/settings/reset";
import { platformFamilyOf, resolveRow } from "@/utils/settings/rowModel";
import type { PageId, SettingKey } from "@/utils/settings/types";
import type { TVRowPlacement } from "./rows/settingRowProps";
import { TVGroupHeader, TVPageTitle } from "./rows/TVGroupHeader";
import { TVRowPlaceContext } from "./rows/TVRow";
import { TVResultLink } from "./rows/TVSearchResult";
import { TVSettingRowView } from "./rows/TVSettingRowView";
import type { TVTextRowProps } from "./rows/TVTextRow";
import { TVResetPageRow } from "./TVResetRows";
import { TVSettingsSplit } from "./TVSettingsPanel";
import { useTVRowsList } from "./useTVRowsList";

interface PageProps {
  readonly page: PageId;
  /** The choices of the selects that name a source, but the languages of the profile. */
  readonly sources?: OptionSources;
  /** Rows whose choices are still on their way: closed until they come. */
  readonly loading?: SettingRowEnv["loading"];
  /**
   * What draws each row that has no setting. A component of its own, not one
   * made in the page's render: that one would mount again, and lose the focus.
   */
  readonly pieces?: Partial<
    Record<KeylessRowId, ComponentType<TVRowPlacement>>
  >;
  /** The rows of the texts the page writes its own way, declared as the pieces are. */
  readonly textRows?: Partial<
    Record<SettingKey, ComponentType<TVTextRowProps>>
  >;
}

type Profile = Omit<SettingRowEnv, "syncPlay" | "updateMediaSettings"> &
  Pick<ResetWriters, "updateMediaSettings" | "profileReady"> & {
    readonly sources?: OptionSources;
  };

const NO_PROFILE: Profile = {
  serverVersion: null,
  updateMediaSettings: () => {
    throw new Error("This settings page has no Jellyfin profile writer.");
  },
  profileReady: true,
};

/** The page's one Jellyfin profile writer: it seeds the profile and runs its own queries. */
const ProfilePage = (props: PageProps) => {
  const { t } = useTranslation();
  const {
    updateMediaSettings,
    serverVersion,
    cultures,
    areCulturesPending,
    isReady,
  } = useMediaPreferences();
  const profile = useMemo<Profile>(
    () => ({
      updateMediaSettings,
      serverVersion,
      // The page of choices would open with no language in it. The audio's
      // write also needs the server's version, the subtitles' one does not.
      loading: new Set<SettingKey>([
        ...(isReady ? [] : (["defaultAudioLanguage"] as const)),
        ...(areCulturesPending ? (["defaultSubtitleLanguage"] as const) : []),
      ]),
      sources: { cultures: cultureChoices(cultures, t) },
      profileReady: isReady,
    }),
    [
      updateMediaSettings,
      serverVersion,
      cultures,
      areCulturesPending,
      isReady,
      t,
    ],
  );
  return <PageBody {...props} profile={profile} />;
};

/**
 * A settings page of the TV, drawn from the same layout and row model as the
 * phone's: the rows on the right, what the one under the focus is about on the
 * left. Pushed over the tab, so its first row asks for the focus. Under the
 * search it gives the rows found alone, as the phone's does.
 */
export const TVSettingsPage = (props: PageProps) =>
  writesToProfile(props.page, platformFamilyOf(Platform)) ? (
    <ProfilePage {...props} />
  ) : (
    <PageBody {...props} profile={NO_PROFILE} />
  );

const PageBody = ({
  page,
  sources: given,
  loading,
  pieces,
  textRows,
  profile,
}: PageProps & { readonly profile: Profile }) => {
  const { t } = useTranslation();
  const rowsList = useTVRowsList();
  const { available: syncPlay } = useSyncPlay();
  const env = useMemo<SettingRowEnv>(
    () => ({
      ...profile,
      syncPlay,
      loading: new Set([...(loading ?? []), ...(profile.loading ?? [])]),
    }),
    [profile, syncPlay, loading],
  );
  const sources = useMemo(
    () => ({ ...given, ...profile.sources }),
    [given, profile.sources],
  );
  const context = useRowContext(env);
  const found = useContext(FoundRowsContext);
  const groups = shownGroups(page, context);
  // Its settings, the ones it hides for now included: the reset covers them.
  const settings = rowsOf(page, context.platform)
    .map(settingRowKey)
    .filter((key) => key !== null);
  const first = groups[0]?.rows[0];
  const { titleKey } = pageOf(page);
  const title = t(titleKey);
  const place = t("home.settings.search.place", {
    page: t("home.settings.settings_title"),
    group: title,
  });

  const settingRow = (
    key: SettingKey,
    where: string,
    placement: TVRowPlacement,
  ) => (
    <TVSettingRowView
      key={key}
      settingKey={key}
      env={env}
      sources={sources}
      place={where}
      textRow={textRows?.[key]}
      {...placement}
    />
  );

  if (found) {
    return found.map((entry) => {
      const group = groups.find(({ rows }) => rows.includes(entry.row))?.group;
      if (!group) return null;
      const key = settingRowKey(entry.row);
      return (
        <TVRowPlaceContext.Provider key={entry.row} value={entry.place}>
          {key === null ? (
            <TVResultLink entry={entry} />
          ) : (
            settingRow(key, entry.place, {
              about: group.descriptionKey ? t(group.descriptionKey) : undefined,
            })
          )}
        </TVRowPlaceContext.Provider>
      );
    });
  }

  return (
    <TVSettingsSplit place={place}>
      <ScrollView {...rowsList}>
        <TVPageTitle text={title} />
        {groups.map(({ group, rows }) => {
          const name = group.titleKey ? t(group.titleKey) : group.name;
          return (
            <Fragment key={group.id}>
              {name ? <TVGroupHeader text={name} /> : null}
              {rows.map((row) => {
                const placement: TVRowPlacement = {
                  about: group.descriptionKey
                    ? t(group.descriptionKey)
                    : undefined,
                  preferred: row === first,
                };
                const key = settingRowKey(row);
                if (key === null) {
                  const Piece = pieces?.[row as KeylessRowId];
                  if (!Piece) {
                    throw new Error(
                      `The ${page} page does not give its "${row}" row: pass it in its pieces.`,
                    );
                  }
                  return <Piece key={row} {...placement} />;
                }
                return settingRow(key, place, placement);
              })}
            </Fragment>
          );
        })}
        {settings.some(isResettable) ? (
          <TVResetPageRow
            page={page}
            place={place}
            changed={settings.some((key) => resolveRow(key, context).changed)}
            writers={{
              syncPlay,
              serverVersion: profile.serverVersion,
              updateMediaSettings: profile.updateMediaSettings,
              profileReady: profile.profileReady,
            }}
          />
        ) : null}
      </ScrollView>
    </TVSettingsSplit>
  );
};
